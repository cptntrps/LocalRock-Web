import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { ArchivePhoto, ArchiveRun, ArchiveRuns } from '../shared/archive.js';
import { log } from './log.js';
import { UserError } from './vacuum/errors.js';

/*
 * The optional archive (LOCALROCK_ARCHIVE_URL): a separate service that keeps every run, its map and
 * its obstacle photos. This server fetches from it and relays the answer, so the browser never talks
 * to the archive. Everything from the archive is checked first: run and photo ids before they go into
 * an address, the run list field by field, and images by type and size. A redirect is never followed.
 */

const RUN_ID = /^\d{4}-\d{2}-\d{2}T\d{6}Z$/;
const PHOTO_ID = /^[A-Za-z0-9]{8,40}$/;
/** A date and time with a UTC offset, the only form a run's start is accepted in. */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;

export const ARCHIVE_TIMEOUT_MS = 10_000;
export const ARCHIVE_MAX_BYTES = 8 * 1024 * 1024;
const MAX_RUNS = 10_000;
const MAX_PHOTOS_PER_RUN = 500;
const MAX_ROOMS_PER_RUN = 64;

/** The archive is down, slow, or answered something this server will not relay (HTTP 502), or has no such image (404). */
export class ArchiveError extends Error {
  constructor(readonly status: 502 | 404, message: string) {
    super(message);
  }
}

/** The run key from a request, or a UserError. Nothing else ever reaches an archive address. */
export function archiveRunId(v: unknown): string {
  if (typeof v !== 'string' || !RUN_ID.test(v)) throw new UserError('Invalid run');
  return v;
}

export function archivePhotoId(v: unknown): string {
  if (typeof v !== 'string' || !PHOTO_ID.test(v)) throw new UserError('Invalid photo');
  return v;
}

/** LOCALROCK_ARCHIVE_URL as a base address without a trailing slash; null when it is not set. */
export function parseArchiveUrl(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim() === '') return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('Invalid LOCALROCK_ARCHIVE_URL: not a valid address');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Invalid LOCALROCK_ARCHIVE_URL: it must start with http:// or https://');
  if (u.username || u.password) throw new Error('Invalid LOCALROCK_ARCHIVE_URL: a user name or password in the address is not supported');
  if (u.search || u.hash) throw new Error('Invalid LOCALROCK_ARCHIVE_URL: leave out the query and the fragment');
  return u.origin + u.pathname.replace(/\/+$/, '');
}

// ---- The run list --------------------------------------------------------------------------

/** Plain text of at most `max` characters, without control characters; null for anything else or nothing. */
function text(v: unknown, max: number): string | null {
  if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  return s === '' ? null : s;
}

/** A number that is zero or more, also when it came as text; null for anything else. */
function amount(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function flag(v: unknown): boolean {
  return v === true || v === 1 || v === 'true' || v === '1';
}

function photoList(v: unknown): ArchivePhoto[] {
  if (!Array.isArray(v)) return [];
  const out: ArchivePhoto[] = [];
  const seen = new Set<string>();
  for (const raw of v) {
    if (out.length >= MAX_PHOTOS_PER_RUN) break;
    if (typeof raw !== 'object' || raw === null) continue;
    const id = (raw as Record<string, unknown>)['id'];
    if (typeof id !== 'string' || !PHOTO_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: text((raw as Record<string, unknown>)['name'], 80) });
  }
  return out;
}

/** One entry of the archive's list in the form the page gets, or null when it can't be read. */
export function normaliseArchiveRun(raw: unknown): ArchiveRun | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const run = r['run'];
  const begin = r['begin_at'];
  if (typeof run !== 'string' || !RUN_ID.test(run)) return null;
  if (typeof begin !== 'string' || !ISO_WITH_OFFSET.test(begin)) return null;
  const beginMs = Date.parse(begin);
  if (!Number.isFinite(beginMs)) return null;
  const fault = r['error'];
  const obstacles = amount(r['obstacles_avoided']);
  return {
    run,
    beginMs,
    minutes: amount(r['minutes']),
    areaM2: amount(r['area_m2']),
    rooms: typeof r['rooms_visited'] === 'string'
      ? r['rooms_visited'].split(',').map((name) => text(name, 60)).filter((name): name is string => name !== null).slice(0, MAX_ROOMS_PER_RUN)
      : [],
    result: text(r['why_finished'], 120),
    fullClean: flag(r['full_clean']),
    obstaclesAvoided: obstacles === null ? null : Math.round(obstacles),
    // A fault the archive wrote in a form other than text is still a fault.
    error: fault === null || fault === undefined || fault === false || fault === '' ? null : text(fault, 200) ?? 'Fault',
    photos: photoList(r['photos']),
    hasMap: typeof r['map'] === 'string' && r['map'] !== '',
  };
}

/** The archive's history.json as the page gets it: unreadable entries left out and counted, newest first. */
export function normaliseArchiveRuns(body: unknown): ArchiveRuns {
  const list = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['runs'] : undefined;
  if (!Array.isArray(list)) throw new ArchiveError(502, 'The archive sent a run list that LocalRock Web does not understand');
  const runs: ArchiveRun[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const raw of list) {
    const run = normaliseArchiveRun(raw);
    if (!run || seen.has(run.run) || runs.length >= MAX_RUNS) { dropped++; continue; }
    seen.add(run.run);
    runs.push(run);
  }
  runs.sort((a, b) => b.beginMs - a.beginMs);
  return { runs, dropped };
}

// ---- Fetching ------------------------------------------------------------------------------

export interface ArchiveImage {
  type: 'image/png' | 'image/jpeg';
  body: Buffer;
}

export interface ArchiveOptions {
  timeoutMs?: number;
  maxBytes?: number;
  /** Extra CA certificate(s) to trust for an https archive. */
  ca?: Buffer;
}

interface Answer {
  status: number;
  type: string;
  body: Buffer;
}

function looksLike(type: string, body: Buffer): boolean {
  if (type === 'image/png') return body.length > 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return body.length > 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
}

export class Archive {
  private readonly timeoutMs: number;
  private readonly maxBytes: number;

  /** `base` is an address from parseArchiveUrl. */
  constructor(private readonly base: string, private readonly options: ArchiveOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? ARCHIVE_TIMEOUT_MS;
    this.maxBytes = options.maxBytes ?? ARCHIVE_MAX_BYTES;
  }

  async runs(): Promise<ArchiveRuns> {
    const a = await this.get('/history.json');
    if (a.status !== 200) {
      let said: string | null = null;
      try { said = text((JSON.parse(a.body.toString('utf8')) as Record<string, unknown>)['error'], 160); } catch { /* no reason given */ }
      throw new ArchiveError(502, `The archive answered HTTP ${a.status}${said ? `: ${said}` : ''}`);
    }
    let body: unknown;
    try {
      body = JSON.parse(a.body.toString('utf8'));
    } catch {
      throw new ArchiveError(502, 'The archive sent a run list that LocalRock Web does not understand');
    }
    return normaliseArchiveRuns(body);
  }

  /** The map of one run, always a PNG. */
  async map(run: unknown): Promise<ArchiveImage> {
    return this.image(`/history/map/${archiveRunId(run)}.png`, ['image/png'], 'The archive has no map for this run');
  }

  async photo(id: unknown): Promise<ArchiveImage> {
    return this.image(`/photo/${archivePhotoId(id)}`, ['image/png', 'image/jpeg'], 'The archive no longer has this photo');
  }

  private async image(path: string, allowed: Array<ArchiveImage['type']>, missing: string): Promise<ArchiveImage> {
    const a = await this.get(path);
    if (a.status === 404) throw new ArchiveError(404, missing);
    if (a.status !== 200) throw new ArchiveError(502, `The archive answered HTTP ${a.status}`);
    const type = allowed.find((t) => t === a.type);
    if (!type || !looksLike(type, a.body)) throw new ArchiveError(502, 'The archive did not answer with an image');
    return { type, body: a.body };
  }

  /**
   * One GET to the archive. `path` is built by this class from checked ids only. The answer is read up to
   * the size limit and within the time limit; a redirect comes back as its own status and is not followed.
   */
  private get(path: string): Promise<Answer> {
    const url = new URL(this.base + path);
    return new Promise<Answer>((resolve, reject) => {
      let settled = false;
      const finish = (error: ArchiveError | null, answer?: Answer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) { req.destroy(); reject(error); } else resolve(answer!);
      };
      const onResponse = (res: IncomingMessage) => {
        const status = res.statusCode ?? 0;
        const type = (res.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
        // Only the body of a 200 is relayed; of any other answer a short start is enough to read its reason.
        const limit = status === 200 ? this.maxBytes : 4096;
        const tooBig = () => finish(new ArchiveError(502, 'The archive sent more than LocalRock Web accepts'));
        if (status === 200 && Number(res.headers['content-length'] ?? 0) > limit) return tooBig();
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          if (settled) return;
          size += chunk.length;
          if (size > limit) {
            if (status === 200) return tooBig();
            chunks.push(chunk.subarray(0, chunk.length - (size - limit)));
            finish(null, { status, type, body: Buffer.concat(chunks) });
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => finish(null, { status, type, body: Buffer.concat(chunks) }));
        res.on('error', (e: NodeJS.ErrnoException) => unreachable(e));
        res.on('aborted', () => unreachable(Object.assign(new Error('aborted'), { code: 'ECONNRESET' })));
      };
      const unreachable = (e: NodeJS.ErrnoException) => {
        if (settled) return;
        log.warn(`Archive request failed: ${e.code ?? e.message}`);
        finish(new ArchiveError(502, 'The archive did not answer'));
      };
      const options = { method: 'GET', agent: false as const, headers: { Accept: 'application/json, image/png, image/jpeg' } };
      const req = url.protocol === 'https:'
        ? httpsRequest(url, { ...options, ...(this.options.ca ? { ca: this.options.ca } : {}) }, onResponse)
        : httpRequest(url, options, onResponse);
      const timer = setTimeout(() => finish(new ArchiveError(502, 'The archive did not answer in time')), this.timeoutMs);
      req.on('error', unreachable);
      req.end();
    });
  }
}
