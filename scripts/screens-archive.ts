import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { ARCHIVE_FIXTURE as FX } from '../sim/archive.js';

/*
 * Clicks through the History tab's Archive view in a real browser, against the simulator and its
 * stand-in archive, and saves screenshots. The server must have the archive set:
 *   LOCALROCK_ARCHIVE_URL=http://127.0.0.1:8577 USE_BUILD=1 npx tsx scripts/with-sim.ts scripts/screens-archive.ts
 * BASE = the LocalRock Web address, OUT = folder for the PNGs, CHROME = path to Chrome or Chromium,
 * CHROME_ARGS = extra browser arguments (--no-sandbox in a container).
 * With ARCHIVE_DOWN=1 and LOCALROCK_ARCHIVE_URL set to an address where nothing listens, it checks
 * instead that the page shows the failure, not an empty list.
 */

const BASE = process.env['BASE'] ?? 'http://127.0.0.1:8080';
const OUT = process.env['OUT'] ?? 'screenshots';
const CHROME = process.env['CHROME'] ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const CHROME_ARGS = (process.env['CHROME_ARGS'] ?? '').split(' ').filter(Boolean);
const ARCHIVE_DOWN = process.env['ARCHIVE_DOWN'] === '1';
mkdirSync(OUT, { recursive: true });

const problems: string[] = [];
const DUID = 'SimS8ProUltra01';

function expect(cond: boolean, what: string): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${what}`);
  if (!cond) problems.push(`check failed: ${what}`);
}

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
  console.log(`shot ${name}`);
}

const rows = (page: Page) => page.locator('tr.clickable');

async function main() {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: CHROME_ARGS });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  // The photo the archive no longer has answers 404 on purpose; the browser logs that as an error.
  // With the archive down, the run list answers 502 on purpose.
  const expected = ARCHIVE_DOWN ? /status of 502/ : /status of 404/;
  page.on('console', (m) => { if (m.type() === 'error' && !expected.test(m.text())) problems.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));

  // Sign in to the simulated server
  await page.goto(BASE);
  await page.getByText('Connect to your server').waitFor();
  await page.getByPlaceholder('https://192.168.1.10:555').fill('https://127.0.0.1:8443');
  await page.getByRole('switch').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('Sign in', { exact: true }).first().waitFor();
  await page.locator('input[type=email]').fill('me@example.com');
  await page.locator('input[type=password]').fill('123456');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Vacuums' }).waitFor();

  // History opens on the robot's own list, now with the source switch
  await page.goto(`${BASE}/#/vac/${DUID}/history`);
  await page.getByText('Working Times').waitFor({ timeout: 30_000 });
  const source = page.getByRole('group', { name: 'History source' });
  expect(await source.getByRole('button', { name: 'Robot' }).getAttribute('aria-pressed') === 'true', 'History starts on Robot');
  await shot(page, 'archive-01-robot');

  // Archive: totals, the filter and the list
  await source.getByRole('button', { name: 'Archive' }).click();
  if (ARCHIVE_DOWN) {
    await page.getByRole('heading', { name: 'The archive could not be read' }).waitFor({ timeout: 30_000 });
    expect(await page.getByText('The archive did not answer', { exact: true }).count() === 1, 'an archive that is down shows the reason');
    expect(await rows(page).count() === 0 && await page.locator('.stat-tile').count() === 0, 'and no list or totals');
    expect(await page.getByRole('button', { name: 'Try again' }).count() === 1, 'with a way to try again');
    await shot(page, 'archive-10-down');
    await source.getByRole('button', { name: 'Robot' }).click();
    await page.getByText('Working Times').waitFor({ timeout: 30_000 });
    expect(await rows(page).count() > 0, "the robot's own history still works");
    await browser.close();
    console.log(problems.length ? `\nPROBLEMS:\n${problems.join('\n')}` : '\nNo console or page errors.\nALL PASSED');
    process.exit(problems.length ? 1 : 0);
  }
  await page.locator('.stat-tile', { hasText: 'With a fault' }).waitFor({ timeout: 15_000 });
  expect((await page.locator('.stat-tile', { hasText: 'Runs' }).locator('.stat-big').innerText()) === String(FX.total), `the header counts ${FX.total} runs`);
  expect((await page.locator('.stat-tile', { hasText: 'With a fault' }).locator('.stat-big').innerText()) === String(FX.faults), `and ${FX.faults} with a fault`);
  expect(await rows(page).count() === 50, 'the list starts with 50 runs');
  expect(await page.getByText(/1 entry of the archive could not be read/).count() === 1, 'the unreadable entry is reported');
  await shot(page, 'archive-02-list');
  await page.getByRole('button', { name: 'Show more' }).click();
  expect(await rows(page).count() === 100, 'Show more adds 50 runs');

  // One run: map, summary, and the photos with their names
  await rows(page).first().click();
  await page.locator('img[alt="Map of this run"]').waitFor({ timeout: 15_000 });
  await page.locator(`img[alt="${FX.namedPhotoName}"]`).waitFor({ timeout: 15_000 });
  await page.getByText('photo not kept').waitFor({ timeout: 15_000 });
  expect(await page.locator('figcaption.muted', { hasText: 'no name' }).count() === 1, 'a photo without a name says "no name", muted');
  expect(await page.getByText('photo not loaded').count() === 0, 'no photo failed to load');
  await shot(page, 'archive-03-run');
  await page.keyboard.press('Escape');

  // Only the runs with a fault; one of them opened
  const filter = page.getByRole('group', { name: 'Runs shown' });
  await filter.getByRole('button', { name: 'With a fault' }).click();
  expect(await rows(page).count() === FX.faults, `the fault filter leaves ${FX.faults} runs`);
  expect(await rows(page).locator('.tag.bad').count() === FX.faults, 'each of them carries the fault mark');
  await shot(page, 'archive-04-faults');
  await rows(page).first().click();
  await page.locator('.modal').getByText(FX.faultText).waitFor({ timeout: 15_000 });
  await page.locator('img[alt="Map of this run"]').waitFor({ timeout: 15_000 });
  await shot(page, 'archive-05-fault-run');
  await page.keyboard.press('Escape');

  // Whole-house runs; the newest of them has no map
  await filter.getByRole('button', { name: 'Whole house' }).click();
  expect(await rows(page).count() === FX.wholeHouse, `the whole-house filter leaves ${FX.wholeHouse} runs`);
  await rows(page).nth(1).click();
  await page.getByText('The archive has no map for this run.').waitFor({ timeout: 15_000 });
  await shot(page, 'archive-06-no-map');
  await page.keyboard.press('Escape');

  // The choice is kept in this browser
  await page.reload();
  await page.locator('.stat-tile', { hasText: 'With a fault' }).waitFor({ timeout: 30_000 });
  expect(await page.getByRole('group', { name: 'History source' }).getByRole('button', { name: 'Archive' }).getAttribute('aria-pressed') === 'true', 'Archive is still picked after a reload');

  // Dark theme, and a phone
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.reload();
  await page.locator('.stat-tile', { hasText: 'With a fault' }).waitFor({ timeout: 30_000 });
  await rows(page).first().click();
  await page.locator(`img[alt="${FX.namedPhotoName}"]`).waitFor({ timeout: 15_000 });
  await shot(page, 'archive-07-dark-run');
  await page.keyboard.press('Escape');
  const phone = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, colorScheme: 'light', hasTouch: true, isMobile: true });
  const p2 = await phone.newPage();
  p2.on('pageerror', (e) => problems.push(`pageerror(phone): ${e.message}`));
  await p2.goto(`${BASE}/#/vac/${DUID}/history`);
  await p2.getByRole('group', { name: 'History source' }).getByRole('button', { name: 'Archive' }).click();
  await p2.locator('.stat-tile', { hasText: 'With a fault' }).waitFor({ timeout: 30_000 });
  await shot(p2, 'archive-08-phone-list');
  await rows(p2).first().click();
  await p2.locator(`img[alt="${FX.namedPhotoName}"]`).waitFor({ timeout: 15_000 });
  await shot(p2, 'archive-09-phone-run');

  await browser.close();
  console.log(problems.length ? `\nPROBLEMS:\n${problems.join('\n')}` : '\nNo console or page errors.\nALL PASSED');
  process.exit(problems.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  console.log(problems.length ? `\nPROBLEMS:\n${problems.join('\n')}` : '');
  process.exit(1);
});
