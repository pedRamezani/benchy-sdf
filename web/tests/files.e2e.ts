/** Exporting STL files and opening your own. */
import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { build, type Fixture } from './build';
import { ball, binary, cube } from './stl';
import { opening, pick } from './e2e';

opening();

const fixtures = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8')) as Fixture[];

test('a shape can be the start, and exports under its name', async ({ page }) => {
  await page.getByRole('combobox', { name: 'Start from' }).click();
  await page.getByRole('option', { name: 'Box', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Box: / })).toHaveText('box((20, 20, 20))');
  await expect(page.getByText('from benchysdf import box', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Lettering')).toHaveCount(0);
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download 3MF' }).click();
  expect((await wait).suggestedFilename()).toBe('box.3mf');
  await expect(page.getByText(/^20.0\s×\s20.0\s×\s20.0\smm, 8.00\scm³/)).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('benchy()', { exact: true })).toBeVisible();
});


/** Chooses what the export button makes. */
async function aim(page: Page, name: string) {
  await page.getByRole('combobox', { name: 'Export' }).click();
  await page.getByRole('option', { name, exact: true }).click();
}

test('downloads a 3MF in mm by default', async ({ page }) => {
  await page.getByRole('combobox', { name: 'Detail' }).click();
  await page.getByRole('option', { name: '0.3 mm' }).click();
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download 3MF' }).click();
  const download = await wait;
  expect(download.suggestedFilename()).toBe('benchy.3mf');
  const file = readFileSync(await download.path());
  expect(file.subarray(0, 4)).toEqual(Buffer.from('PK\x03\x04', 'binary'));
  expect(file.includes(Buffer.from('3D/3dmodel.model'))).toBe(true);
  const [, x, y, z] = (await page.getByText(/cm³/).textContent())!.match(/([\d.]+)\s×\s([\d.]+)\s×\s([\d.]+)\smm/)!.map(Number);
  expect(x).toBeCloseTo(60, 0); expect(y).toBeCloseTo(31, 0); expect(z).toBeCloseTo(48, 0);
});

test('an export can be cancelled while it runs', async ({ page }) => {
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.getByRole('combobox', { name: 'Detail' }).click();
  await page.getByRole('option', { name: '0.1 mm' }).click();
  await page.getByRole('button', { name: 'Download 3MF' }).click();
  const cancel = page.getByRole('button', { name: /^Cancel export, meshing, \d+%$/ });
  await expect(cancel).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Export' })).toBeDisabled();
  await cancel.click();
  await expect(page.getByText('Export cancelled.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download 3MF' })).toBeEnabled();
  await page.waitForTimeout(1000);
  expect(downloads).toBe(0);
});

test('Open in OrcaSlicer uploads a 3MF and links the slicer to it', async ({ page }) => {
  const url = 'https://benchysdf.fyi/f/0123456789abcdef0123456789abcdef/box.3mf';
  let posted: { name: string | null; body: Buffer | null } | undefined;
  await page.route('/api/files?*', (route) => {
    posted = { name: new URL(route.request().url()).searchParams.get('name'), body: route.request().postDataBuffer() };
    return route.fulfill({ status: 201, json: { url } });
  });
  await page.getByRole('combobox', { name: 'Start from' }).click();
  await page.getByRole('option', { name: 'Box', exact: true }).click();
  await aim(page, 'OrcaSlicer');
  await expect(page.getByText(/^Uploads only the 3MF: the link works for 1\shour, the file is deleted after about a day\.$/)).toBeVisible();
  await page.getByRole('button', { name: 'Open in OrcaSlicer' }).click();
  const open = page.getByRole('link', { name: 'Open in OrcaSlicer' });
  await expect(open).toHaveAttribute('href', `orcaslicer://open?file=${encodeURIComponent(url)}`);
  expect(posted?.name).toBe('box');
  expect(posted?.body?.subarray(0, 4)).toEqual(Buffer.from('PK\x03\x04', 'binary'));
  await expect(page.getByText(/^20.0\s×\s20.0\s×\s20.0\smm, 8.00\scm³.*Uploaded; the link works for 1\shour\.$/)).toBeVisible();
  // The notice is its own line: the export's note does not replace it.
  await expect(page.getByText(/^Uploads only the 3MF/)).toBeVisible();
  // If the slicer does not open, the same file is a download away.
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download 3MF instead' }).click();
  expect((await wait).suggestedFilename()).toBe('box.3mf');
});

test('a file of the user\'s own goes up as "model", with the notice still shown', async ({ page }) => {
  let name: string | null = '';
  await page.route('/api/files?*', (route) => {
    name = new URL(route.request().url()).searchParams.get('name');
    return route.fulfill({ status: 201, json: { url: 'https://benchysdf.fyi/f/0123456789abcdef0123456789abcdef/model.3mf' } });
  });
  await page.getByRole('combobox', { name: 'Detail' }).click();
  await page.getByRole('option', { name: '0.3 mm' }).click();
  await aim(page, 'OrcaSlicer');
  await pick(page, 'client-prototype.stl', binary(cube(20)));
  await expect(page.getByText(/, read in/)).toBeVisible();
  await expect(page.getByText(/^Uploads only the 3MF/)).toBeVisible();
  await page.getByRole('button', { name: 'Open in OrcaSlicer' }).click();
  await expect(page.getByRole('link', { name: 'Open in OrcaSlicer' })).toBeVisible({ timeout: 30_000 });
  expect(name).toBe('model');
  // Downloaded, it keeps its own name.
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download 3MF instead' }).click();
  expect((await wait).suggestedFilename()).toBe('client-prototype-sdf.3mf');
});

test('a refused upload offers the 3MF that was made, without meshing again', async ({ page }) => {
  await page.route('/api/files?*', (route) => route.fulfill({ status: 429, json: { error: 'too many uploads, wait a minute' } }));
  await page.getByRole('combobox', { name: 'Detail' }).click();
  await page.getByRole('option', { name: '0.3 mm' }).click();
  await aim(page, 'OrcaSlicer');
  await page.getByRole('button', { name: 'Open in OrcaSlicer' }).click();
  await expect(page.getByText(/Upload failed \(too many uploads, wait a minute\): download it instead\.$/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open in OrcaSlicer' })).toHaveCount(0);
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download 3MF instead' }).click();
  expect((await wait).suggestedFilename()).toBe('benchy.3mf');
});

test('a slicer remembered from the last visit says it uploads before anything is pressed', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('benchysdf.target', 'orca'));
  await page.reload();
  await page.waitForFunction(() => window.benchy);
  await expect(page.getByRole('button', { name: 'Open in OrcaSlicer' })).toBeVisible();
  await expect(page.getByText(/^Uploads only the 3MF: the link works for 1\shour/)).toBeVisible();
});

test('downloads a printable STL', async ({ page }) => {
  await page.getByRole('combobox', { name: 'Detail' }).click();
  await page.getByRole('option', { name: '0.3 mm' }).click();
  await aim(page, 'STL file');
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download STL' }).click();
  const file = readFileSync(await (await wait).path());
  expect(file.length).toBe(84 + 50 * file.readUInt32LE(80));
  const [, x, y, z, volume] = (await page.getByText(/cm³/).textContent())!.match(/([\d.]+)\s×\s([\d.]+)\s×\s([\d.]+)\smm, ([\d.]+)/)!.map(Number);
  expect(x).toBeCloseTo(60, 0); expect(y).toBeCloseTo(31, 0); expect(z).toBeCloseTo(48, 0);
  expect(Math.abs(volume - 15.55)).toBeLessThan(0.1);
  // SDF.mass() says 19.28 g with the centre of mass at (1.38, -0.00, 13.52).
  const [, grams, ...center] = (await page.getByText(/cm³/).textContent())!.match(/([\d.]+)\sg in PLA, centre of mass at \((-?[\d.]+),\s(-?[\d.]+),\s(-?[\d.]+)\)\smm/)!.map(Number);
  expect(Math.abs(grams - 19.28)).toBeLessThan(0.15);
  [1.38, 0, 13.52].forEach((x, k) => expect(Math.abs(center[k] - x)).toBeLessThan(0.15));
});


test('an STL of the boat measures like the CAD model', async ({ page }) => {
  await page.locator('input[name=stl]').setInputFiles(new URL('../../models/3dbenchy.stl', import.meta.url).pathname);
  await expect(page.getByText(/, read in/)).toBeVisible({ timeout: 90_000 });
  console.log(await page.getByText(/, read in/).textContent());
  // The file is centred on the bed, the CAD model is not. An offset does not care where the model is.
  for (const { name, ops, surface } of fixtures.filter((f) => ['inflate', 'shell', 'hollow'].includes(f.name))) {
    const pipe = build({ ops }), moved = surface.map((x, i) => (i % 3 ? x : x - 0.82466));
    const all = await page.evaluate(([pipe, moved]) => Array.from(window.benchy!.renderer.sample(pipe, moved), Math.abs), [pipe, moved] as const);
    all.sort((a, b) => a - b);
    const mean = all.reduce((a, b) => a + b) / all.length;
    console.log(name + ': mean ' + mean.toFixed(4) + ' max ' + all.at(-1)!.toFixed(3));
    expect.soft(mean, name).toBeLessThan(0.02);
    expect.soft(all.at(-1)!, name).toBeLessThan(0.15);
  }
});

test('a small STL: controls fit its size, export works, the boat comes back', async ({ page }) => {
  await page.goto('/#' + encodeURIComponent(JSON.stringify([['twist', { rate: 2 }, 1]])));
  await page.waitForFunction(() => window.benchy);
  await expect(page.getByText('.twist(2)')).toBeVisible();
  await pick(page, 'bead.stl', binary(ball(4)));
  await expect(page.getByText('load("bead.stl")')).toBeVisible();
  await expect(page.getByText(/^8\s×\s8\s×\s8\smm/)).toBeVisible();
  await expect(page.getByText('.twist(2)')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add operation' }).click();
  await page.getByRole('button', { name: /^Hollow/ }).click();
  await expect(page.getByRole('button', { name: /^Hollow: / })).toHaveText('.hollow(0.24)');
  await page.getByRole('button', { name: 'Add operation' }).click();
  await page.getByRole('button', { name: /^Cut/ }).click();
  await expect(page.getByRole('button', { name: /^Cut: / })).toHaveText('.cut("z", 2, keep="above")');
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download 3MF' }).click();
  expect((await wait).suggestedFilename()).toBe('bead-sdf.3mf');
  await expect(page.getByText(/^(7.9|8.0)\s×\s(7.9|8.0)\s×\s6.0\smm/)).toBeVisible();
  await page.getByRole('button', { name: 'Back to Benchy' }).click();
  await expect(page.getByText('.twist(2)')).toBeVisible();
  await expect(page.getByText('benchy()', { exact: true })).toBeVisible();
});

test('a file that cannot be used changes nothing and says why', async ({ page }) => {
  await pick(page, 'photo.jpg', new Uint8Array(500).fill(7));
  await expect(page.getByText('photo.jpg could not be opened: this is not an STL file')).toBeVisible();
  await pick(page, 'open.stl', binary(cube(20).slice(4)));
  await expect(page.getByText('open.stl could not be opened: the mesh is an open surface')).toBeVisible();
  await expect(page.getByText('benchy()', { exact: true })).toBeVisible();
  // A skin closes it, when asked. The cube without its bottom becomes a box open at the bottom, a little larger.
  await page.getByRole('button', { name: 'Close it with a thin skin' }).click();
  await expect(page.getByText(/^20\.\d\s×\s20\.\d\s×\s20\.\d\smm, [\d,]+\striangles, closed with a 0\.\d+\smm skin/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/^load\("open\.stl", wrap=0\.\d+\)$/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close it with a thin skin' })).toHaveCount(0);
});
