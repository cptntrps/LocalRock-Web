import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ARCHIVE_MAX_BYTES, ARCHIVE_TIMEOUT_MS, Archive, ArchiveError, archivePhotoId, archiveRunId, normaliseArchiveRun, normaliseArchiveRuns, parseArchiveUrl,
} from '../server/archive.js';
import { UserError } from '../server/vacuum/errors.js';
import { archiveAreaLabel, archiveDurationLabel, archivePhotoNames, archiveRunMatches } from '../shared/archive.js';
import { ARCHIVE_FIXTURE as FX, archiveFixtureBody, startArchiveStandIn, type ArchiveStandIn } from '../sim/archive.js';

/* The optional archive: the checks on ids, the run list, the limits on what is relayed, and the routes. */

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

// ---- A local server that answers what a test tells it to ----

interface Upstream { url: string; port: number; seen: string[]; close(): Promise<void> }
const open: Array<{ close(): Promise<void> }> = [];

async function upstream(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<Upstream> {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => { seen.push(req.url ?? ''); handler(req, res); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const up: Upstream = {
    url: `http://127.0.0.1:${port}`, port, seen,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
  open.push(up);
  return up;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()));
});

/** The ArchiveError a call ends in. */
async function refusal(work: Promise<unknown>): Promise<ArchiveError> {
  const e = await work.then(() => null, (err: unknown) => err);
  expect(e).toBeInstanceOf(ArchiveError);
  return e as ArchiveError;
}

describe('archive ids', () => {
  it('takes a run key and a photo id in their exact forms', () => {
    expect(archiveRunId('2026-03-14T083000Z')).toBe('2026-03-14T083000Z');
    expect(archivePhotoId('simPhotoCable001')).toBe('simPhotoCable001');
    expect(archivePhotoId('a1B2c3D4')).toBe('a1B2c3D4');
    expect(archivePhotoId('x'.repeat(40))).toBe('x'.repeat(40));
  });

  it('refuses everything else, before any address is built', () => {
    const badRuns = [
      '', '2026-03-14', '2026-03-14T08:30:00Z', '2026-03-14T083000', '2026-03-14T083000Z.png', ' 2026-03-14T083000Z', '2026-03-14T083000Z\n',
      '../2026-03-14T083000Z', '..%2F2026-03-14T083000Z', '2026-03-14T083000Z/../../photo/x', '%2e%2e%2fhistory', 'http://evil.example/2026-03-14T083000Z',
      '//evil.example/x', '2026-03-14T083000Z?x=1', '2026-03-14T083000Z#x', 20260314, null, undefined, ['2026-03-14T083000Z'],
    ];
    for (const v of badRuns) expect(() => archiveRunId(v), String(v)).toThrow(UserError);
    const badPhotos = [
      '', 'short', 'x'.repeat(41), '../history.json', '..%2F..%2Fhistory.json', '..%2Fhistory', 'abcd/efgh1234', 'abcd\\efgh1234', 'abcdefgh.jpg',
      'http://evil.example/abcdefgh', 'https:%2F%2Fevil.example', '//evil.example', 'abcdefgh?x=1', 'abcd efgh', 'abcdefgh\n', 'abcdéfgh1', 12345678, null, undefined,
    ];
    for (const v of badPhotos) expect(() => archivePhotoId(v), String(v)).toThrow(UserError);
  });
});

describe('LOCALROCK_ARCHIVE_URL', () => {
  it('is off when unset or empty', () => {
    expect(parseArchiveUrl(undefined)).toBeNull();
    expect(parseArchiveUrl('')).toBeNull();
    expect(parseArchiveUrl('   ')).toBeNull();
  });

  it('becomes a base address without a trailing slash', () => {
    expect(parseArchiveUrl('http://archive.example:8577')).toBe('http://archive.example:8577');
    expect(parseArchiveUrl(' http://archive.example:8577/ ')).toBe('http://archive.example:8577');
    expect(parseArchiveUrl('https://archive.example/robot//')).toBe('https://archive.example/robot');
  });

  it('refuses an address it can not use, without repeating it', () => {
    for (const bad of ['archive.example:8577', 'ftp://archive.example', 'file:///etc/passwd', 'http://user:secret@archive.example', 'http://archive.example/?a=1', 'http://archive.example/#x', 'not an address']) {
      expect(() => parseArchiveUrl(bad), bad).toThrow(/Invalid LOCALROCK_ARCHIVE_URL/);
      try { parseArchiveUrl(bad); } catch (e) { expect((e as Error).message).not.toContain('secret'); }
    }
  });
});

describe('archive run list', () => {
  const good = {
    begin_at: '2026-03-14T09:30:00+01:00', minutes: 58.4, area_m2: 37.52, rooms_visited: 'Kitchen, Living room', why_finished: 'Finished cleaning',
    full_clean: false, obstacles_avoided: 31, error: null, photos: [{ id: 'simPhotoCable001', name: 'power cable' }, { id: 'simPhotoSock0002', name: null }],
    run: '2026-03-14T083000Z', map: '/history/map/2026-03-14T083000Z.png',
  };

  it('reads a run as the contract gives it', () => {
    expect(normaliseArchiveRun(good)).toEqual({
      run: '2026-03-14T083000Z', beginMs: Date.UTC(2026, 2, 14, 8, 30, 0), minutes: 58.4, areaM2: 37.52, rooms: ['Kitchen', 'Living room'],
      result: 'Finished cleaning', fullClean: false, obstaclesAvoided: 31, error: null,
      photos: [{ id: 'simPhotoCable001', name: 'power cable' }, { id: 'simPhotoSock0002', name: null }], hasMap: true,
    });
  });

  it('turns loose types into the expected ones', () => {
    const r = normaliseArchiveRun({
      ...good, minutes: '41.5', area_m2: ' 12 ', rooms_visited: ' Kitchen ,, Hallway , ', why_finished: 7, full_clean: 'true', obstacles_avoided: '3.6',
      error: 12, map: null, photos: [{ id: 'simPhotoCable001', name: '  ' }, { id: 'simPhotoSock0002', name: 5 }],
    })!;
    expect(r).toMatchObject({ minutes: 41.5, areaM2: 12, rooms: ['Kitchen', 'Hallway'], result: '7', fullClean: true, obstaclesAvoided: 4, error: '12', hasMap: false });
    expect(r.photos).toEqual([{ id: 'simPhotoCable001', name: null }, { id: 'simPhotoSock0002', name: '5' }]);
    expect(normaliseArchiveRun({ ...good, minutes: 'long', area_m2: -3, rooms_visited: null, why_finished: '', obstacles_avoided: null, photos: 'none', map: '' }))
      .toMatchObject({ minutes: null, areaM2: null, rooms: [], result: null, obstaclesAvoided: null, photos: [], hasMap: false });
    expect(normaliseArchiveRun({ ...good, rooms_visited: ['Kitchen'], full_clean: 'no', error: '' })).toMatchObject({ rooms: [], fullClean: false, error: null });
    // A fault that is not text is still a fault.
    expect(normaliseArchiveRun({ ...good, error: { code: 5 } })!.error).toBe('Fault');
  });

  it('keeps text plain and short', () => {
    const r = normaliseArchiveRun({ ...good, why_finished: `<img src=x onerror=alert(1)>\u0000\n${'x'.repeat(500)}`, error: 'a\tb\r\nc', photos: [{ id: 'simPhotoCable001', name: 'n'.repeat(300) }] })!;
    expect(r.result).toHaveLength(120);
    expect(r.result!.startsWith('<img src=x onerror=alert(1)> x')).toBe(true);
    expect(r.error).toBe('a b c');
    expect(r.photos[0]!.name).toHaveLength(80);
  });

  it('drops an entry without a usable run key or start', () => {
    for (const bad of [
      null, 'run', 5, [], {}, { ...good, run: '../history' }, { ...good, run: '2026-03-14T083000Z.png' }, { ...good, run: 20260314 }, { ...good, run: undefined },
      { ...good, begin_at: 'yesterday' }, { ...good, begin_at: '1' }, { ...good, begin_at: '2026-03-14T09:30:00' }, { ...good, begin_at: '2026-13-45T09:30:00+01:00' }, { ...good, begin_at: 1773477000 },
    ]) expect(normaliseArchiveRun(bad), JSON.stringify(bad)).toBeNull();
  });

  it('drops photos without a usable id, and repeats', () => {
    const r = normaliseArchiveRun({ ...good, photos: [{ id: '../x', name: 'a' }, { id: 'simPhotoCable001', name: 'b' }, { id: 'simPhotoCable001', name: 'again' }, null, 'simPhotoSock0002', { name: 'no id' }] })!;
    expect(r.photos).toEqual([{ id: 'simPhotoCable001', name: 'b' }]);
  });

  it('leaves unreadable and repeated entries out, counts them, and sorts newest first', () => {
    const older = { ...good, run: '2026-03-10T083000Z', begin_at: '2026-03-10T08:30:00Z' };
    const out = normaliseArchiveRuns({ count: 5, runs: [older, good, { ...good }, { run: 'x' }, null] });
    expect(out.runs.map((r) => r.run)).toEqual(['2026-03-14T083000Z', '2026-03-10T083000Z']);
    expect(out.dropped).toBe(3);
  });

  it('refuses an answer that is not a run list', () => {
    for (const bad of [null, [], 'runs', {}, { runs: 'none' }, { runs: { a: 1 } }]) expect(() => normaliseArchiveRuns(bad)).toThrow(ArchiveError);
  });

  it("reads the simulator's list: every case the page handles is in it", () => {
    const out = normaliseArchiveRuns(archiveFixtureBody());
    expect(out.runs).toHaveLength(FX.total);
    expect(out.dropped).toBe(FX.unreadable);
    expect(out.runs[0]!.run).toBe(FX.newestRun);
    expect(out.runs.every((r, i) => i === 0 || out.runs[i - 1]!.beginMs > r.beginMs)).toBe(true);
    expect(out.runs.every((r) => typeof r.minutes === 'number' && typeof r.areaM2 === 'number')).toBe(true);
    expect(out.runs.filter((r) => archiveRunMatches(r, 'fault'))).toHaveLength(FX.faults);
    expect(out.runs.filter((r) => archiveRunMatches(r, 'whole'))).toHaveLength(FX.wholeHouse);
    expect(out.runs.filter((r) => archiveRunMatches(r, 'all'))).toHaveLength(FX.total);
    expect(out.runs.find((r) => r.run === FX.faultRun)).toMatchObject({ error: FX.faultText, hasMap: true });
    expect(out.runs.find((r) => r.run === FX.noMapRun)).toMatchObject({ hasMap: false, rooms: [], fullClean: true });
    expect(out.runs[0]!.photos.map((p) => p.id)).toEqual([FX.namedPhoto, FX.unnamedPhoto, FX.gonePhoto]);
  });

  it('labels duration and area like the robot history, with a dash for none', () => {
    expect(archiveDurationLabel(58.4)).toBe('58 min');
    expect(archiveDurationLabel(0.5)).toBe('30 s');
    expect(archiveAreaLabel(37.52)).toBe('38 m²');
    expect(archiveDurationLabel(null)).toBe('—');
    expect(archiveAreaLabel(null)).toBe('—');
  });
});

describe('archive relay limits', () => {
  const ID = 'simPhotoCable001';
  const RUN = '2026-03-14T083000Z';

  it('keeps the documented limits by default', () => {
    expect(ARCHIVE_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(ARCHIVE_TIMEOUT_MS).toBe(10_000);
  });

  it('relays a PNG or a JPEG, and asks only the address of the checked id', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const up = await upstream((req, res) => {
      if (req.url?.startsWith('/photo/')) res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(jpeg);
      else res.writeHead(200, { 'Content-Type': 'image/png; charset=binary' }).end(PNG);
    });
    const archive = new Archive(up.url);
    expect(await archive.photo(ID)).toEqual({ type: 'image/jpeg', body: jpeg });
    expect(await archive.map(RUN)).toEqual({ type: 'image/png', body: PNG });
    expect(up.seen).toEqual([`/photo/${ID}`, `/history/map/${RUN}.png`]);
  });

  it('asks the archive nothing for an id it does not accept', async () => {
    const up = await upstream((_req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }).end(PNG); });
    const archive = new Archive(up.url);
    await expect(archive.photo('../history.json')).rejects.toBeInstanceOf(UserError);
    await expect(archive.photo('..%2Fhistory.json')).rejects.toBeInstanceOf(UserError);
    await expect(archive.map('../../photo/x')).rejects.toBeInstanceOf(UserError);
    await expect(archive.map(`http://evil.example/${RUN}`)).rejects.toBeInstanceOf(UserError);
    expect(up.seen).toEqual([]);
  });

  it('refuses a content type that is not an image it relays', async () => {
    for (const type of ['text/html', 'image/svg+xml', 'application/json', 'image/gif', '']) {
      const up = await upstream((_req, res) => { res.writeHead(200, type ? { 'Content-Type': type } : {}).end('<script>alert(1)</script>'); });
      const e = await refusal(new Archive(up.url).photo(ID));
      expect(e.status).toBe(502);
      expect(e.message).toBe('The archive did not answer with an image');
    }
  });

  it('refuses a body that is not the image its type says, and a JPEG as a map', async () => {
    const html = await upstream((_req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }).end('<html><script>alert(1)</script></html>'); });
    expect((await refusal(new Archive(html.url).photo(ID))).status).toBe(502);
    const jpeg = await upstream((_req, res) => { res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(Buffer.from([0xff, 0xd8, 0xff, 0xe0])); });
    expect((await refusal(new Archive(jpeg.url).map(RUN))).message).toBe('The archive did not answer with an image');
  });

  it('refuses more than the size limit, announced or not', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(4000)]);
    const announced = await upstream((_req, res) => { res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': big.length }).end(big); });
    const streamed = await upstream((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.write(PNG);
      const more = setInterval(() => { if (!res.write(Buffer.alloc(512))) clearInterval(more); }, 2);
      res.on('close', () => clearInterval(more));
    });
    for (const up of [announced, streamed]) {
      const e = await refusal(new Archive(up.url, { maxBytes: 2048 }).photo(ID));
      expect(e.status).toBe(502);
      expect(e.message).toBe('The archive sent more than LocalRock Web accepts');
    }
    const list = await upstream((_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ runs: [], pad: 'x'.repeat(4000) })); });
    expect((await refusal(new Archive(list.url, { maxBytes: 2048 }).runs())).status).toBe(502);
    // Just under the limit goes through.
    expect((await new Archive(announced.url, { maxBytes: big.length }).photo(ID)).body).toHaveLength(big.length);
  });

  it('gives up after the time limit, on a silent archive and on one that stalls mid-answer', async () => {
    const silent = await upstream(() => { /* never answers */ });
    const stalls = await upstream((_req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }); res.write(PNG); });
    for (const up of [silent, stalls]) {
      const began = Date.now();
      const e = await refusal(new Archive(up.url, { timeoutMs: 150 }).photo(ID));
      expect(e.status).toBe(502);
      expect(e.message).toBe('The archive did not answer in time');
      expect(Date.now() - began).toBeLessThan(2_000);
    }
  });

  it('reports an archive that is down, without its address', async () => {
    const up = await upstream(() => undefined);
    await up.close();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const work of [new Archive(up.url).runs(), new Archive(up.url).photo(ID), new Archive(up.url).map(RUN)]) {
      const e = await refusal(work);
      expect(e.status).toBe(502);
      expect(e.message).toBe('The archive did not answer');
      expect(e.message).not.toContain(String(up.port));
    }
    expect(warn.mock.calls.flat().join(' ')).not.toContain(String(up.port));
    warn.mockRestore();
  });

  it('reports a connection that drops mid-answer', async () => {
    const up = await upstream((_req, res) => { res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': 5000 }); res.write(PNG); setTimeout(() => res.destroy(), 20); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect((await refusal(new Archive(up.url).photo(ID))).message).toBe('The archive did not answer');
    warn.mockRestore();
  });

  it('does not follow a redirect', async () => {
    const other = await upstream((_req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }).end(PNG); });
    for (const status of [301, 302, 307, 308]) {
      const up = await upstream((req, res) => { res.writeHead(status, { Location: `${other.url}${req.url}` }).end(); });
      const e = await refusal(new Archive(up.url).photo(ID));
      expect(e.status).toBe(502);
      expect(e.message).toBe(`The archive answered HTTP ${status}`);
    }
    expect(other.seen).toEqual([]);
  });

  it('tells a missing image (404) from a failure', async () => {
    const up = await upstream((req, res) => { res.writeHead(req.url?.startsWith('/photo/') ? 404 : 500, { 'Content-Type': 'application/json' }).end('{"error":"x"}'); });
    const gone = await refusal(new Archive(up.url).photo(ID));
    expect([gone.status, gone.message]).toEqual([404, 'The archive no longer has this photo']);
    const broken = await refusal(new Archive(up.url).map(RUN));
    expect([broken.status, broken.message]).toEqual([502, 'The archive answered HTTP 500']);
    const noMap = await upstream((_req, res) => { res.writeHead(404).end(); });
    expect((await refusal(new Archive(noMap.url).map(RUN))).status).toBe(404);
  });

  it('passes on the reason the archive gives for a failed list, as short plain text', async () => {
    const up = await upstream((_req, res) => { res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: `database is locked\n${'x'.repeat(5000)}` })); });
    const e = await refusal(new Archive(up.url).runs());
    expect(e.status).toBe(502);
    expect(e.message).toBe('The archive answered HTTP 502');
    const short = await upstream((_req, res) => { res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'database is locked' })); });
    expect((await refusal(new Archive(short.url).runs())).message).toBe('The archive answered HTTP 502: database is locked');
    const missing = await upstream((_req, res) => { res.writeHead(404).end('nope'); });
    expect((await refusal(new Archive(missing.url).runs())).message).toBe('The archive answered HTTP 404');
  });

  it('refuses a list that is not JSON', async () => {
    const up = await upstream((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>login</html>'); });
    const e = await refusal(new Archive(up.url).runs());
    expect([e.status, e.message]).toEqual([502, 'The archive sent a run list that LocalRock Web does not understand']);
  });
});

// ---- The routes, on the real HTTP layer ----

interface Web { base: string; close(): Promise<void> }
const dataDir = mkdtempSync(join(tmpdir(), 'lrw-archive-test-'));

/** A LocalRock Web server as index.ts builds it, with the given environment; no robot server is set up. */
async function startWeb(env: { archive?: string; password?: string }): Promise<Web> {
  vi.resetModules();
  vi.stubEnv('LOCALROCK_ARCHIVE_URL', env.archive ?? '');
  vi.stubEnv('LOCALROCK_PASSWORD', env.password ?? '');
  vi.stubEnv('LOCALROCK_DATA_DIR', mkdtempSync(join(dataDir, 'data-')));
  vi.stubEnv('LOCALROCK_CA_FILE', '');
  vi.stubEnv('LOCALROCK_WEB_DIR', join(dataDir, 'no-page'));
  vi.stubEnv('HOST', '');
  vi.stubEnv('PORT', '');
  const { App } = await import('../server/app.js');
  const { createHttp } = await import('../server/http.js');
  const app = new App();
  const server = createServer(createHttp(app));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((r) => { app.link.stop(); server.closeAllConnections(); server.close(() => r()); }),
  };
}

/** GET with the path exactly as written (fetch would tidy "/../" away before sending). */
function rawGet(base: string, path: string): Promise<{ status: number; body: string }> {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: u.hostname, port: u.port, path, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

const ARCHIVE_PATHS = ['/api/archive/runs', `/api/archive/map/${FX.newestRun}.png`, `/api/archive/photo/${FX.namedPhoto}`];

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('archive routes, feature off', () => {
  let web: Web;
  beforeAll(async () => { web = await startWeb({}); });
  afterAll(() => web.close());

  it('answers 404 on every archive address, exactly as for any unknown one', async () => {
    const unknown = await fetch(`${web.base}/api/nothing-here`);
    for (const path of ARCHIVE_PATHS) {
      const res = await fetch(`${web.base}${path}`);
      expect(res.status, path).toBe(404);
      expect(await res.json()).toEqual({ ok: false, error: 'Not found' });
      expect(res.status).toBe(unknown.status);
    }
  });

  it('tells the page there is no archive', async () => {
    const state = (await (await fetch(`${web.base}/api/state`)).json()) as { ok: boolean; result: { app: Record<string, unknown> } };
    expect(state.ok).toBe(true);
    expect(state.result.app['hasArchive']).toBe(false);
  });
});

describe('archive routes, feature on', () => {
  let web: Web;
  let archive: ArchiveStandIn;
  beforeAll(async () => {
    archive = await startArchiveStandIn();
    web = await startWeb({ archive: `${archive.url}/` });
  });
  afterAll(async () => { await web.close(); await archive.close(); });

  it('tells the page there is an archive, and never where', async () => {
    const res = await fetch(`${web.base}/api/state`);
    const body = await res.text();
    expect((JSON.parse(body) as { result: { app: Record<string, unknown> } }).result.app['hasArchive']).toBe(true);
    expect(body).not.toContain(archive.url.replace('http://', ''));
    expect(body).not.toMatch(/archiveUrl/i);
  });

  it('returns the checked run list', async () => {
    const res = await fetch(`${web.base}/api/archive/runs`);
    expect(res.status).toBe(200);
    const { ok, result } = (await res.json()) as { ok: boolean; result: { runs: Array<Record<string, unknown>>; dropped: number } };
    expect(ok).toBe(true);
    expect(result.runs).toHaveLength(FX.total);
    expect(result.dropped).toBe(FX.unreadable);
    expect(result.runs[0]).toMatchObject({ run: FX.newestRun, hasMap: true, rooms: ['Kitchen', 'Living room'] });
    expect(Object.keys(result.runs[0]!).sort()).toEqual(['areaM2', 'beginMs', 'error', 'fullClean', 'hasMap', 'minutes', 'obstaclesAvoided', 'photos', 'result', 'rooms', 'run']);
  });

  it('relays a map and a photo with their image type', async () => {
    const map = await fetch(`${web.base}/api/archive/map/${FX.newestRun}.png`);
    expect([map.status, map.headers.get('content-type'), map.headers.get('x-content-type-options'), map.headers.get('cache-control')]).toEqual([200, 'image/png', 'nosniff', 'no-store']);
    expect(Buffer.from(await map.arrayBuffer()).subarray(0, 8).equals(PNG.subarray(0, 8))).toBe(true);
    const photo = await fetch(`${web.base}/api/archive/photo/${FX.namedPhoto}`);
    expect([photo.status, photo.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
    expect(Buffer.from(await photo.arrayBuffer()).subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });

  it('answers 404 for a photo that is gone and a run without a map', async () => {
    const gone = await fetch(`${web.base}/api/archive/photo/${FX.gonePhoto}`);
    expect(gone.status).toBe(404);
    expect(await gone.json()).toEqual({ ok: false, error: 'The archive no longer has this photo' });
    const noMap = await fetch(`${web.base}/api/archive/map/${FX.noMapRun}.png`);
    expect(noMap.status).toBe(404);
    expect(await noMap.json()).toEqual({ ok: false, error: 'The archive has no map for this run' });
  });

  it('refuses ids that are not in the exact form, and asks the archive nothing', async () => {
    archive.seen.length = 0;
    const refused = [
      '/api/archive/photo/..%2F..%2Fhistory.json', '/api/archive/photo/..%2Fhistory', '/api/archive/photo/%2E%2E%2Fhistory.json', '/api/archive/photo/short',
      '/api/archive/photo/http:%2F%2Fevil.example%2Fabcdefgh', '/api/archive/photo/%2F%2Fevil.example', `/api/archive/photo/${FX.namedPhoto}.jpg`, `/api/archive/photo/${FX.namedPhoto}%00`,
      '/api/archive/map/..%2F..%2Fhistory.json.png', `/api/archive/map/..%2F${FX.newestRun}.png`, '/api/archive/map/http:%2F%2Fevil.example%2Fx.png', '/api/archive/map/2026-03-14.png',
      `/api/archive/map/${FX.newestRun}.png.png`,
    ];
    for (const path of refused) {
      const res = await rawGet(web.base, path);
      expect(res.status, path).toBe(400);
      expect(JSON.parse(res.body), path).toMatchObject({ ok: false });
    }
    // Real path segments never reach an archive route at all.
    for (const path of ['/api/archive/photo/../../history.json', `/api/archive/photo/${FX.namedPhoto}/extra`, `/api/archive/map/${FX.newestRun}`, '/api/archive/history.json', '/api/archive/']) {
      expect((await rawGet(web.base, path)).status, path).toBe(404);
    }
    expect(archive.seen).toEqual([]);
  });
});

describe('archive routes, archive down', () => {
  let web: Web;
  beforeAll(async () => {
    const dead = await startArchiveStandIn();
    await dead.close();
    web = await startWeb({ archive: dead.url });
  });
  afterAll(() => web.close());

  it('answers 502 with a short reason, not an empty list', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const path of ARCHIVE_PATHS) {
      const res = await fetch(`${web.base}${path}`);
      expect(res.status, path).toBe(502);
      expect(await res.json()).toEqual({ ok: false, error: 'The archive did not answer' });
    }
    warn.mockRestore();
  });
});

describe('archive routes behind the page password', () => {
  let web: Web;
  let archive: ArchiveStandIn;
  beforeAll(async () => {
    archive = await startArchiveStandIn();
    web = await startWeb({ archive: archive.url, password: 'a-long-test-password' });
  });
  afterAll(async () => { await web.close(); await archive.close(); });

  it('answers 401 without a session and asks the archive nothing', async () => {
    for (const path of ARCHIVE_PATHS) expect((await fetch(`${web.base}${path}`)).status, path).toBe(401);
    expect(archive.seen).toEqual([]);
  });

  it('answers once signed in', async () => {
    const login = await fetch(`${web.base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: web.base }, body: JSON.stringify({ password: 'a-long-test-password' }) });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    for (const path of ARCHIVE_PATHS) expect((await fetch(`${web.base}${path}`, { headers: { Cookie: cookie } })).status, path).toBe(200);
  });
});

describe('archive photo names', () => {
  const run = (key: string, beginMs: number, photos: Array<{ id: string; name: string | null }>) => ({
    run: key, beginMs, minutes: null, areaM2: null, rooms: [], result: null, fullClean: false, obstaclesAvoided: null, error: null, photos, hasMap: false,
  });

  it('gives the newest name of each photo and leaves out photos without a name', () => {
    const names = archivePhotoNames([
      run('2026-03-02T083000Z', 2, [{ id: 'photoAAAA0001', name: 'power cable' }, { id: 'photoBBBB0002', name: null }]),
      run('2026-03-01T083000Z', 1, [{ id: 'photoAAAA0001', name: 'cable' }, { id: 'photoCCCC0003', name: 'shoe' }]),
    ]);
    expect([...names.entries()]).toEqual([['photoAAAA0001', 'power cable'], ['photoCCCC0003', 'shoe']]);
  });

  it('is empty for an archive without photos', () => {
    expect(archivePhotoNames([run('2026-03-01T083000Z', 1, [])]).size).toBe(0);
  });
});
