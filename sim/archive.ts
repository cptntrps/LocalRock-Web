import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { crc32 } from '../server/protocol/crc32.js';

/*
 * A stand-in for the optional archive service (README, "Archive"): the three addresses LocalRock Web
 * reads, answered from fixed data. The simulator runs it, and the tests start their own copy.
 * The list has a run with a fault, a run without a map, a photo that is gone (404), values in loose
 * types, and one entry that can't be read, so every case the page handles shows up.
 */

/** The cases the tests and the end-to-end checks look for. */
export const ARCHIVE_FIXTURE = {
  /** Readable runs, and the one entry that is not. */
  total: 134,
  unreadable: 1,
  faults: 9,
  wholeHouse: 46,
  newestRun: '2026-03-14T083000Z',
  faultRun: '2026-03-13T170500Z',
  faultText: 'Main brush jammed',
  noMapRun: '2026-03-12T083000Z',
  namedPhoto: 'simPhotoCable001',
  namedPhotoName: 'power cable',
  unnamedPhoto: 'simPhotoSock0002',
  gonePhoto: 'simPhotoGone0003',
} as const;

interface RawRun {
  begin_at: string;
  minutes: number | string;
  area_m2: number | string;
  rooms_visited: string | null;
  why_finished: string;
  full_clean: boolean;
  obstacles_avoided: number;
  error: string | null;
  photos: Array<{ id: string; name: string | null }>;
  run: string;
  map: string | null;
}

const pad = (n: number) => String(n).padStart(2, '0');

function olderRuns(): RawRun[] {
  const out: RawRun[] = [];
  // One run a day at 08:30 UTC, going back from 2026-03-11.
  for (let i = 0; i < 131; i++) {
    const day = new Date(Date.UTC(2026, 2, 11 - i, 8, 30, 0));
    const date = `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
    const run = `${date}T083000Z`;
    const whole = i % 3 === 0;
    const fault = i % 17 === 5;
    const minutes = 30 + (i * 7) % 45 + 0.5;
    const area = 18 + (i * 5) % 30 + 0.25;
    out.push({
      begin_at: `${date}T09:30:00+01:00`,
      // Some values come as text; the server turns them back into numbers.
      minutes: i % 10 === 0 ? String(minutes) : minutes,
      area_m2: i % 10 === 0 ? String(area) : area,
      rooms_visited: whole ? 'Kitchen, Living room, Bedroom, Hallway' : i % 2 === 0 ? 'Kitchen, Living room' : 'Bedroom',
      why_finished: fault ? 'Cleanup Interrupted' : 'Finished cleaning',
      full_clean: whole,
      obstacles_avoided: (i * 13) % 90,
      error: fault ? 'Robot stuck' : null,
      photos: [],
      run,
      map: `/history/map/${run}.png`,
    });
  }
  return out;
}

const RUNS: RawRun[] = [
  {
    begin_at: '2026-03-14T09:30:00+01:00', minutes: 58.4, area_m2: 37.52, rooms_visited: 'Kitchen, Living room', why_finished: 'Finished cleaning',
    full_clean: false, obstacles_avoided: 31, error: null,
    photos: [
      { id: ARCHIVE_FIXTURE.namedPhoto, name: ARCHIVE_FIXTURE.namedPhotoName },
      { id: ARCHIVE_FIXTURE.unnamedPhoto, name: null },
      { id: ARCHIVE_FIXTURE.gonePhoto, name: 'shoe' },
    ],
    run: ARCHIVE_FIXTURE.newestRun, map: `/history/map/${ARCHIVE_FIXTURE.newestRun}.png`,
  },
  {
    begin_at: '2026-03-13T18:05:00+01:00', minutes: 12.4, area_m2: 6.5, rooms_visited: 'Kitchen', why_finished: 'Cleanup Interrupted',
    full_clean: true, obstacles_avoided: 17, error: ARCHIVE_FIXTURE.faultText,
    photos: [{ id: ARCHIVE_FIXTURE.namedPhoto, name: ARCHIVE_FIXTURE.namedPhotoName }],
    run: ARCHIVE_FIXTURE.faultRun, map: `/history/map/${ARCHIVE_FIXTURE.faultRun}.png`,
  },
  {
    begin_at: '2026-03-12T09:30:00+01:00', minutes: 81, area_m2: 52.3, rooms_visited: null, why_finished: 'Finished cleaning',
    full_clean: true, obstacles_avoided: 0, error: null, photos: [], run: ARCHIVE_FIXTURE.noMapRun, map: null,
  },
  ...olderRuns(),
];

/** What history.json answers; the last entry has no usable run key or start. */
export function archiveFixtureBody(): { count: number; with_map: number; runs: unknown[] } {
  return {
    count: RUNS.length + 1,
    with_map: RUNS.filter((r) => r.map !== null).length,
    runs: [...RUNS, { run: '../history', begin_at: 'yesterday', minutes: 5, photos: [] }],
  };
}

// ---- Images --------------------------------------------------------------------------------

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), out.length - 4);
  return out;
}

/** An RGB PNG from a function of the pixel position. */
function png(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * (1 + width * 3) + 1 + x * 3);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

/** A plain floor plan: four rooms, dark walls, and the robot's route as light stripes. */
function floorPlan(): Buffer {
  const rooms: Array<[number, number, number, number, [number, number, number]]> = [
    [20, 20, 180, 120, [223, 180, 124]], [180, 20, 340, 120, [140, 190, 230]],
    [20, 120, 130, 220, [160, 210, 160]], [130, 120, 340, 220, [238, 150, 150]],
  ];
  return png(360, 240, (x, y) => {
    const room = rooms.find(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1);
    if (!room) return [245, 245, 245];
    const [x0, y0, x1, y1, colour] = room;
    if (x - x0 < 3 || x1 - x <= 3 || y - y0 < 3 || y1 - y <= 3) return [70, 70, 70];
    return (y - y0) % 12 === 6 && x - x0 > 10 && x1 - x > 10 ? [255, 255, 255] : colour;
  });
}

const mapPng = floorPlan();
const photoJpeg = readFileSync(fileURLToPath(new URL('../test/fixtures/sim_obstacle.jpg', import.meta.url)));
const photoIds = new Set(RUNS.flatMap((r) => r.photos.map((p) => p.id)).filter((id) => id !== ARCHIVE_FIXTURE.gonePhoto));
const runsWithMap = new Set(RUNS.filter((r) => r.map !== null).map((r) => r.run));

// ---- Server --------------------------------------------------------------------------------

export interface ArchiveStandIn {
  /** Base address, as LOCALROCK_ARCHIVE_URL takes it. */
  url: string;
  /** Every path it was asked for, in order. */
  seen: string[];
  close(): Promise<void>;
}

/** Start the stand-in on 127.0.0.1; port 0 picks a free one. */
export function startArchiveStandIn(port = 0): Promise<ArchiveStandIn> {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0]!;
    seen.push(path);
    const send = (status: number, type: string, body: Buffer | string) => {
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    };
    const notFound = () => send(404, 'application/json', JSON.stringify({ error: 'not found' }));
    if (req.method !== 'GET') return notFound();
    if (path === '/history.json') return send(200, 'application/json', JSON.stringify(archiveFixtureBody()));
    const map = /^\/history\/map\/([^/]+)\.png$/.exec(path);
    if (map) return runsWithMap.has(map[1]!) ? send(200, 'image/png', mapPng) : notFound();
    const photo = /^\/photo\/([^/]+)$/.exec(path);
    if (photo) return photoIds.has(photo[1]!) ? send(200, 'image/jpeg', photoJpeg) : notFound();
    notFound();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        seen,
        close: () => new Promise<void>((done) => { server.close(() => done()); }),
      });
    });
  });
}
