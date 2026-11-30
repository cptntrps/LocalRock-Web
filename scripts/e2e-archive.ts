import { request as httpRequest } from 'node:http';
import type { ArchiveRuns } from '../shared/archive.js';
import { ARCHIVE_FIXTURE as FX } from '../sim/archive.js';

/*
 * End-to-end check of the optional archive: the three /api/archive addresses of a LocalRock Web
 * server that was started with LOCALROCK_ARCHIVE_URL set to the simulator's stand-in archive.
 *   LOCALROCK_ARCHIVE_URL=http://127.0.0.1:8577 npx tsx scripts/with-sim.ts scripts/e2e-archive.ts
 * Run with BASE=http://127.0.0.1:<port>.
 */

const BASE = process.env['BASE'] ?? 'http://127.0.0.1:8080';

let failures = 0;
function check(cond: boolean, what: string): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${what}`);
  if (!cond) failures++;
}

/** GET with the path exactly as written (fetch would tidy "/../" away before sending). */
function rawStatus(path: string): Promise<number> {
  const u = new URL(BASE);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: u.hostname, port: u.port, path }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  const state = (await (await fetch(`${BASE}/api/state`)).json()) as { result: { app: { hasArchive: boolean } } };
  if (state.result.app.hasArchive !== true) {
    console.error('This server has no archive. Start it with LOCALROCK_ARCHIVE_URL=http://127.0.0.1:8577 (the simulator serves a stand-in there).');
    process.exit(2);
  }
  check(!JSON.stringify(state).includes('8577'), 'the app state says there is an archive, not where it is');

  // The run list
  const listRes = await fetch(`${BASE}/api/archive/runs`);
  const list = (await listRes.json()) as { ok: boolean; result: ArchiveRuns };
  const runs = list.result?.runs ?? [];
  check(listRes.status === 200 && list.ok && runs.length === FX.total, `run list arrives checked (${runs.length} runs)`);
  check(list.result?.dropped === FX.unreadable, `the unreadable entry is left out and counted (${list.result?.dropped})`);
  check(runs[0]?.run === FX.newestRun && runs.every((r, i) => i === 0 || runs[i - 1]!.beginMs > r.beginMs), 'newest run first');
  check(runs.every((r) => typeof r.minutes === 'number' && typeof r.areaM2 === 'number'), 'numbers sent as text come back as numbers');
  check(runs.filter((r) => r.error !== null).length === FX.faults && runs.find((r) => r.run === FX.faultRun)?.error === FX.faultText, 'runs with a fault carry the fault text');
  check(runs.filter((r) => r.fullClean).length === FX.wholeHouse, 'whole-house runs are marked');
  check(runs.find((r) => r.run === FX.noMapRun)?.hasMap === false, 'a run without a map says so');
  const photos = runs[0]?.photos ?? [];
  check(photos.length === 3 && photos[0]?.name === FX.namedPhotoName && photos[1]?.name === null, 'photos come with their name, or none');

  // A run's map
  const map = await fetch(`${BASE}/api/archive/map/${FX.newestRun}.png`);
  const mapBytes = Buffer.from(await map.arrayBuffer());
  check(map.status === 200 && map.headers.get('content-type') === 'image/png' && mapBytes.subarray(1, 4).toString('ascii') === 'PNG', `a run's map is relayed as a PNG (${mapBytes.length} bytes)`);
  const noMap = await fetch(`${BASE}/api/archive/map/${FX.noMapRun}.png`);
  check(noMap.status === 404 && ((await noMap.json()) as { ok: boolean }).ok === false, 'a run without a map answers 404');

  // Photos
  const photo = await fetch(`${BASE}/api/archive/photo/${FX.namedPhoto}`);
  const photoBytes = Buffer.from(await photo.arrayBuffer());
  check(photo.status === 200 && photo.headers.get('content-type') === 'image/jpeg' && photoBytes[0] === 0xff && photoBytes[1] === 0xd8, `a photo is relayed as a JPEG (${photoBytes.length} bytes)`);
  check(photo.headers.get('x-content-type-options') === 'nosniff', 'relayed images are not sniffed');
  const gone = await fetch(`${BASE}/api/archive/photo/${FX.gonePhoto}`);
  check(gone.status === 404 && /no longer/.test(((await gone.json()) as { error: string }).error), 'a photo the archive no longer has answers 404');

  // Ids are checked before the archive is asked.
  check(await rawStatus('/api/archive/photo/..%2F..%2Fhistory.json') === 400, 'a photo id with an encoded path is refused');
  check(await rawStatus('/api/archive/photo/http:%2F%2Fevil.example%2Fabcdefgh') === 400, 'a photo id that is an address is refused');
  check(await rawStatus(`/api/archive/map/..%2F${FX.newestRun}.png`) === 400, 'a run key with an encoded path is refused');
  check(await rawStatus('/api/archive/photo/../../history.json') === 404, 'a real path under a photo is not found');
  check(await rawStatus('/api/archive/history.json') === 404, 'no other archive address is passed on');

  console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
