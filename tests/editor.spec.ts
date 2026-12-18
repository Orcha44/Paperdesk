import { test, expect, type Page } from '@playwright/test';
import { PDFDict, PDFDocument, PDFName, StandardFonts, concatTransformationMatrix, degrees, drawObject, popGraphicsState, pushGraphicsState, rgb } from 'pdf-lib';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

const fixtures = path.resolve('tests/.generated');
const imagePath = path.join(fixtures, 'sample.png');
const sourcePath = path.join(fixtures, 'two-pages.pdf');
const rotatedPath = path.join(fixtures, 'rotated-cropped.pdf');
const deleteSourcePath = path.join(fixtures, 'delete-source.pdf');

function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  const header = Buffer.alloc(4); header.writeUInt32BE(data.length);
  const footer = Buffer.alloc(4); footer.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([header, body, footer]);
}

test.beforeAll(async () => {
  await mkdir(fixtures, { recursive: true });
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 2; index++) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawText(`Original searchable page ${index + 1}`, { x: 50, y: 760, font, size: 22, color: rgb(.2, .35, .28) });
    page.drawLine({ start: { x: 50, y: 730 }, end: { x: 545, y: 730 }, color: rgb(.8, .85, .8) });
  }
  await writeFile(sourcePath, await doc.save());
  const rotated = await PDFDocument.create();
  for (const angle of [0, 90, 180, 270]) {
    const page = rotated.addPage([660, 860]);
    page.setCropBox(30, 40, 600, 780);
    page.setRotation(degrees(angle));
    page.drawText(`Rotation ${angle}`, { x: 60, y: 760, size: 22 });
  }
  await writeFile(rotatedPath, await rotated.save());
  const deleteSource = await PDFDocument.create();
  const deletePage = deleteSource.addPage([595.28, 841.89]);
  deletePage.drawRectangle({ x: 280, y: 0, width: 315.28, height: 841.89, color: rgb(232 / 255, 220 / 255, 199 / 255) });
  for (const x of [80, 330]) {
    deletePage.drawRectangle({ x, y: 841.89 - 160, width: 100, height: 40, color: rgb(0, 0, 0) });
  }
  deletePage.drawRectangle({ x: 80, y: 841.89 - 300, width: 160, height: 70, color: rgb(0, 0, 0) });
  await writeFile(deleteSourcePath, await deleteSource.save());
  const header = Buffer.alloc(13);
  header.writeUInt32BE(180, 0); header.writeUInt32BE(120, 4); header[8] = 8; header[9] = 2;
  const pixels = Buffer.alloc(120 * (1 + 180 * 3));
  for (let y = 0; y < 120; y++) for (let x = 0; x < 180; x++) {
    const offset = y * 541 + 1 + x * 3;
    pixels[offset] = 80 + Math.floor(x / 3);
    pixels[offset + 1] = 110 + Math.floor(y / 3);
    pixels[offset + 2] = 85;
  }
  await writeFile(imagePath, Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]));
});

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Opening your workspace…')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Export PDF', exact: true })).toBeEnabled();
});

async function addText(page: Page, content = 'Hello PDF') {
  await page.getByRole('button', { name: 'Add text tool', exact: true }).click();
  await page.locator('.upper-canvas').click({ position: { x: 90, y: 110 } });
  await page.getByLabel('Text content', { exact: true }).fill(content);
  await page.getByLabel('Text content', { exact: true }).press('Tab');
}

async function number(page: Page, label: string, value: number) {
  await page.getByLabel(label, { exact: true }).fill(String(value));
  await page.getByLabel(label, { exact: true }).press('Enter');
}

async function project(page: Page) {
  const next = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  return JSON.parse(await readFile((await (await next).path())!, 'utf8'));
}

async function pdfDownload(page: Page) {
  const next = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
  const download = await next;
  const file = (await download.path())!;
  return { file, bytes: await readFile(file) };
}

async function deleteArea(page: Page, start: [number, number], end: [number, number]) {
  await page.getByRole('button', { name: 'Delete tool', exact: true }).click();
  await dragArea(page, start, end);
}

async function dragArea(page: Page, start: [number, number], end: [number, number]) {
  const canvas = (await page.locator('.upper-canvas').boundingBox())!;
  const zoom = Number(await page.getByLabel('Zoom level', { exact: true }).inputValue()) / 100;
  await page.mouse.move(canvas.x + start[0] * zoom, canvas.y + start[1] * zoom);
  await page.mouse.down();
  await page.mouse.move(canvas.x + end[0] * zoom, canvas.y + end[1] * zoom, { steps: 6 });
  await page.mouse.up();
}

async function copyPixels(page: Page, src: string, points: [number, number][]) {
  return page.evaluate(async ({ src, points }) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    return points.map(([x, y]) => Array.from(context.getImageData(x * image.width, y * image.height, 1, 1).data));
  }, { src, points });
}

async function backgroundPixels(page: Page, width: number, height: number, points: [number, number][]) {
  return page.locator('.pdf-background').evaluate(async (element, { width, height, points }) => {
    const image = element as HTMLImageElement;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    return points.map(([x, y]) => Array.from(context.getImageData(
      Math.floor(x * canvas.width / width), Math.floor(y * canvas.height / height), 1, 1,
    ).data));
  }, { width, height, points });
}

test('Hebrew and English text supports fonts, styling, move, resize, and rotation', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await addText(page, 'שלום עולם · Hello world');
  await page.getByRole('button', { name: 'עברית RTL', exact: true }).click();
  await page.getByLabel('Font family', { exact: true }).selectOption('Tahoma');
  await page.getByLabel('Bold', { exact: true }).click();
  await page.getByLabel('Italic', { exact: true }).click();
  await page.getByLabel('Underline', { exact: true }).click();
  await number(page, 'Font size', 32);
  await number(page, 'Width', 350);
  await number(page, 'Height', 48);
  await number(page, 'Rotation', 18);
  await number(page, 'X position', 80);
  await number(page, 'Y position', 120);
  const saved = await project(page);
  const object = saved.pages[0].objects.objects[0];
  expect(object).toMatchObject({ text: 'שלום עולם · Hello world', fontFamily: 'Tahoma', fontSize: 32, fontWeight: 'bold', fontStyle: 'italic', underline: true, direction: 'rtl', textAlign: 'right', angle: 18, left: 80, top: 120 });
  expect(errors).toEqual([]);
  await writeFile(path.join(fixtures, 'styled-text.pdf'), (await pdfDownload(page)).bytes);
});

test('Ctrl+Z and Ctrl+Y undo and redo transforms, deletion, and creation', async ({ page }) => {
  await addText(page, 'Undo me');
  await number(page, 'Rotation', 27);
  await page.keyboard.press('Control+z');
  expect((await project(page)).pages[0].objects.objects[0].angle).toBe(0);
  await page.keyboard.press('Control+y');
  expect((await project(page)).pages[0].objects.objects[0].angle).toBe(27);
  await page.getByRole('button', { name: 'Undo me', exact: true }).click();
  await page.keyboard.press('Delete');
  await expect(page.locator('.canvas-item-count')).toHaveText('0 items on page');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.canvas-item-count')).toHaveText('1 item on page');
  await page.keyboard.press('Control+y');
  await expect(page.locator('.canvas-item-count')).toHaveText('0 items on page');
});

test('images can be added, resized, rotated, dragged, and duplicated', async ({ page }) => {
  await page.getByTestId('image-input').setInputFiles(imagePath);
  await expect(page.getByRole('heading', { name: 'Image settings' })).toBeVisible();
  await number(page, 'Width', 210);
  await number(page, 'Height', 140);
  await number(page, 'Rotation', -15);
  const x = Number(await page.getByLabel('X position', { exact: true }).inputValue());
  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.getByLabel('X position', { exact: true })).toHaveValue(String(x + 10));
  await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  const saved = await project(page);
  expect(saved.pages[0].objects.objects).toHaveLength(2);
  expect(saved.pages[0].objects.objects[0]).toMatchObject({ type: 'Image', angle: -15 });
  expect(saved.pages[0].objects.objects[1].src).toMatch(/^data:image\/png;base64,/);
});

test('pencil strokes remain selectable and transformable with undo', async ({ page }) => {
  await page.getByRole('button', { name: 'Pencil tool', exact: true }).click();
  const canvas = (await page.locator('.upper-canvas').boundingBox())!;
  await page.mouse.move(canvas.x + 60, canvas.y + 160);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 100, canvas.y + 180, { steps: 5 });
  await page.mouse.move(canvas.x + 160, canvas.y + 145, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('.canvas-item-count')).toHaveText('1 item on page');
  await page.getByRole('button', { name: 'Select tool', exact: true }).click();
  await page.getByRole('button', { name: 'Pencil drawing', exact: true }).click();
  await number(page, 'Rotation', 35);
  await number(page, 'Width', 200);
  const saved = await project(page);
  expect(saved.pages[0].objects.objects[0]).toMatchObject({ type: 'Path', angle: 35 });
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+y');
  await page.getByRole('button', { name: 'Pencil drawing', exact: true }).click();
  await expect(page.getByLabel('Rotation', { exact: true })).toHaveValue('35');
});

test('delete areas support color, reverse dragging, zoom, history, clipboard and project reopening', async ({ page }) => {
  await page.getByLabel('Zoom level', { exact: true }).selectOption('50');
  await page.getByRole('button', { name: 'Delete tool', exact: true }).click();
  await expect(page.getByLabel('Custom delete color', { exact: true })).toHaveValue('#ffffff');
  await page.locator('.upper-canvas').click({ position: { x: 60, y: 80 } });
  await expect(page.locator('.canvas-item-count')).toHaveText('0 items on page');
  await deleteArea(page, [240, 180], [80, 120]);
  await expect(page.locator('.canvas-item-count')).toHaveText('1 item on page');
  const initial = (await project(page)).pages[0].objects.objects[0];
  expect(initial).toMatchObject({ type: 'Rect', deleteRegion: true, fill: '#ffffff', stroke: null, strokeWidth: 0, opacity: 1, rx: 0, ry: 0 });
  // Mouse events round to CSS pixels, equivalent to two page points at 50% zoom.
  expect(Math.abs(initial.left - 80)).toBeLessThan(2);
  expect(Math.abs(initial.top - 120)).toBeLessThan(2);
  expect(Math.abs(initial.width - 160)).toBeLessThan(2);
  expect(Math.abs(initial.height - 60)).toBeLessThan(2);
  await page.keyboard.press('Control+z');
  await expect(page.locator('.canvas-item-count')).toHaveText('0 items on page');
  await page.keyboard.press('Control+y');
  await page.getByRole('button', { name: 'Delete area', exact: true }).click();
  await page.getByLabel('Custom delete color', { exact: true }).fill('#e8dcc7');
  await number(page, 'Width', 190);
  await number(page, 'Rotation', 18);
  await page.keyboard.press('Control+c');
  await page.getByRole('button', { name: 'Add blank page', exact: true }).click();
  await page.keyboard.press('Control+v');
  await expect(page.locator('.canvas-item-count')).toHaveText('1 item on page');
  const saved = await project(page);
  const original = saved.pages[0].objects.objects[0];
  const copy = saved.pages[1].objects.objects[0];
  expect(copy).toMatchObject({ type: 'Rect', deleteRegion: true, fill: '#e8dcc7', stroke: null, strokeWidth: 0, angle: 18 });
  expect(copy.left).toBeCloseTo(original.left + 20);
  expect(copy.top).toBeCloseTo(original.top + 20);
  await page.getByTestId('document-input').setInputFiles({ name: 'delete-areas.paperdesk', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(saved)) });
  await expect(page.getByRole('button', { name: 'Go to page 2', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Delete area', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Delete settings' })).toBeVisible();
  await expect(page.getByLabel('Custom delete color', { exact: true })).toHaveValue('#e8dcc7');
  expect((await project(page)).pages).toEqual(saved.pages);
  await page.keyboard.press('Escape');
  await page.keyboard.press('e');
  await expect(page.getByRole('button', { name: 'Delete tool', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const canvas = (await page.locator('.upper-canvas').boundingBox())!;
  await page.mouse.move(canvas.x + 50, canvas.y + 120);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 150, canvas.y + 160, { steps: 3 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect((await project(page)).pages).toEqual(saved.pages);
  await page.getByRole('button', { name: 'Delete tool', exact: true }).click();
  await page.screenshot({ path: path.join(fixtures, 'delete-panel.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel('Custom delete color', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete tool', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: path.join(fixtures, 'delete-mobile.png') });
});

test('delete export uses solid borderless PDF fills, has clean edges and preserves layer order', async ({ page }) => {
  await page.getByTestId('document-input').setInputFiles(deleteSourcePath);
  // A cold PDF.js worker can take longer to load than the default assertion timeout.
  await expect(page.locator('.pdf-background')).toBeVisible({ timeout: 30000 });
  await deleteArea(page, [70, 110], [210, 170]);
  await page.getByLabel('Custom delete color', { exact: true }).fill('#e8dcc7');
  await deleteArea(page, [320, 110], [440, 170]);
  const saved = await project(page);
  const exported = await pdfDownload(page);
  const pdf = await PDFDocument.load(exported.bytes);
  // With only delete areas, no raster overlay or alpha mask should be embedded.
  expect(pdf.getPage(0).node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)?.keys() ?? []).toHaveLength(0);
  await writeFile(path.join(fixtures, 'delete-clean.pdf'), exported.bytes);
  await page.getByTestId('document-input').setInputFiles({ name: 'delete-clean.pdf', mimeType: 'application/pdf', buffer: exported.bytes });
  await expect(page.locator('.canvas-item-count')).toHaveText('0 items on page');
  for (const [left, right, expected] of [[65, 215, [255, 255, 255, 255]], [315, 445, [232, 220, 199, 255]]] as const) {
    const points: [number, number][] = [];
    // Include the inside and outside of all four edges, where raster fringes appear.
    for (let y = 105; y <= 175; y += .5) for (let x = left; x <= right; x += 2) points.push([x, y]);
    const pixels = await backgroundPixels(page, 595.28, 841.89, points);
    expect(pixels.every((pixel) => pixel.every((channel, index) => Math.abs(channel - expected[index]) <= 1))).toBe(true);
  }
  expect(await backgroundPixels(page, 595.28, 841.89, [[100, 250]])).toEqual([[0, 0, 0, 255]]);

  await page.getByTestId('document-input').setInputFiles({ name: 'delete-layers.paperdesk', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(saved)) });
  await page.getByRole('button', { name: 'Shapes tool', exact: true }).click();
  await page.getByRole('button', { name: 'Add rectangle', exact: true }).click();
  await page.getByRole('button', { name: 'Shape color #be5446', exact: true }).click();
  await page.getByLabel('Fill shape', { exact: true }).check();
  await number(page, 'X position', 90);
  await number(page, 'Y position', 230);
  await number(page, 'Width', 120);
  await number(page, 'Height', 60);
  await page.getByRole('button', { name: 'Delete tool', exact: true }).click();
  await page.getByRole('button', { name: 'Delete color #ffffff', exact: true }).click();
  await deleteArea(page, [70, 210], [250, 320]);
  await page.getByRole('button', { name: 'Shapes tool', exact: true }).click();
  await page.getByRole('button', { name: 'Add rectangle', exact: true }).click();
  await page.getByRole('button', { name: 'Shape color #4666ac', exact: true }).click();
  await page.getByRole('button', { name: 'Fill color #4666ac', exact: true }).click();
  await number(page, 'X position', 120);
  await number(page, 'Y position', 250);
  await number(page, 'Width', 50);
  await number(page, 'Height', 25);
  const layered = await pdfDownload(page);
  await writeFile(path.join(fixtures, 'delete-layers.pdf'), layered.bytes);
  await page.getByTestId('document-input').setInputFiles({ name: 'delete-layers.pdf', mimeType: 'application/pdf', buffer: layered.bytes });
  await expect(page.locator('.canvas-item-count')).toHaveText('0 items on page');
  expect(await backgroundPixels(page, 595.28, 841.89, [[80, 240], [100, 240], [145, 260], [220, 295]]))
    .toEqual([[255, 255, 255, 255], [255, 255, 255, 255], [70, 102, 172, 255], [255, 255, 255, 255]]);
});

test('delete fills follow scaled and rotated rectangles on cropped PDF pages in every rotation', async ({ page }) => {
  await page.getByTestId('document-input').setInputFiles(rotatedPath);
  await expect(page.getByRole('button', { name: 'Go to page 4', exact: true })).toBeEnabled();
  for (let index = 1; index <= 4; index++) {
    await page.getByRole('button', { name: `Go to page ${index}`, exact: true }).click();
    await deleteArea(page, [70, 180], [220, 250]);
    await page.getByRole('button', { name: 'Delete area', exact: true }).click();
    await page.getByRole('button', { name: 'Delete color #4666ac', exact: true }).click();
    await number(page, 'Width', 190);
    await number(page, 'Height', 55);
    await number(page, 'Rotation', 21);
  }
  const saved = await project(page);
  const exported = await pdfDownload(page);
  const pdf = await PDFDocument.load(exported.bytes);
  expect(pdf.getPages().map((item) => item.getRotation().angle)).toEqual([0, 90, 180, 270]);
  for (const item of pdf.getPages()) expect(item.getCropBox()).toEqual({ x: 30, y: 40, width: 600, height: 780 });
  await writeFile(path.join(fixtures, 'delete-rotated.pdf'), exported.bytes);
  await page.getByTestId('document-input').setInputFiles({ name: 'delete-rotated.pdf', mimeType: 'application/pdf', buffer: exported.bytes });
  await expect(page.getByRole('button', { name: 'Go to page 4', exact: true })).toBeEnabled();
  for (let index = 1; index <= 4; index++) {
    await page.getByRole('button', { name: `Go to page ${index}`, exact: true }).click();
    const model = saved.pages[index - 1];
    const region = model.objects.objects[0];
    const angle = region.angle * Math.PI / 180;
    const points: [number, number][] = [[4, 4], [185, 4], [4, 50], [185, 50], [95, 27]].map(([x, y]) => [
      region.left + x * Math.cos(angle) - y * Math.sin(angle),
      region.top + x * Math.sin(angle) + y * Math.cos(angle),
    ]);
    expect(await backgroundPixels(page, model.width, model.height, points)).toEqual(points.map(() => [70, 102, 172, 255]));
  }
});

test('an added item can be grabbed on the page and resized with a corner handle', async ({ page }) => {
  await addText(page, 'Drag and resize');
  const before = (await project(page)).pages[0].objects.objects[0];
  const box = (await page.locator('.upper-canvas').boundingBox())!;
  const zoom = Number(await page.getByLabel('Zoom level', { exact: true }).inputValue()) / 100;
  const center = { x: box.x + (before.left + before.width / 2) * zoom, y: box.y + (before.top + before.height / 2) * zoom };
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + 45, center.y + 35, { steps: 8 });
  await page.mouse.up();
  const moved = (await project(page)).pages[0].objects.objects[0];
  expect(moved.left - before.left).toBeCloseTo(45 / zoom, 0);
  expect(moved.top - before.top).toBeCloseTo(35 / zoom, 0);
  const corner = { x: box.x + (moved.left + (moved.width + moved.strokeWidth) * moved.scaleX) * zoom + 5,
    y: box.y + (moved.top + (moved.height + moved.strokeWidth) * moved.scaleY) * zoom + 5 };
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(corner.x + 70, corner.y + 25, { steps: 8 });
  await page.mouse.up();
  const resized = (await project(page)).pages[0].objects.objects[0];
  expect(resized.scaleX).toBeGreaterThan(moved.scaleX + .1);
  expect(resized.scaleX / moved.scaleX).toBeCloseTo(resized.scaleY / moved.scaleY, 4);
  expect(resized.width).toBe(moved.width);
  expect(resized.height).toBe(moved.height);
  expect(resized.fontSize).toBe(moved.fontSize);
});

test('history shortcuts use physical keys on Hebrew layouts and work from property controls', async ({ page }) => {
  await addText(page, 'Keyboard layouts');
  await number(page, 'Rotation', 27);
  await page.getByLabel('Font family', { exact: true }).focus();
  const shortcut = async (key: string, code: string, shiftKey = false, metaKey = false) => {
    await page.evaluate(({ key, code, shiftKey, metaKey }) => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {
        key, code, shiftKey, metaKey, ctrlKey: !metaKey, bubbles: true, cancelable: true,
      }));
    }, { key, code, shiftKey, metaKey });
  };
  await shortcut('ז', 'KeyZ');
  expect((await project(page)).pages[0].objects.objects[0].angle).toBe(0);
  await shortcut('ז', 'KeyZ', true);
  expect((await project(page)).pages[0].objects.objects[0].angle).toBe(27);
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('button', { name: 'Redo (Ctrl+Y)', exact: true })).toBeEnabled();
  await shortcut('ט', 'KeyY');
  expect((await project(page)).pages[0].objects.objects[0].angle).toBe(27);
  await shortcut('ז', 'KeyZ', false, true);
  expect((await project(page)).pages[0].objects.objects[0].angle).toBe(0);

  await page.getByRole('button', { name: 'Keyboard layouts', exact: true }).click();
  await page.getByLabel('Rotation', { exact: true }).fill('42');
  await page.keyboard.press('Control+z');
  expect((await project(page)).pages[0].objects.objects[0].angle).toBe(0);
  await page.keyboard.press('Control+y');
  expect((await project(page)).pages[0].objects.objects[0].angle).toBe(42);
});

test('undo and redo finish a canvas text edit and restore its contents', async ({ page }) => {
  await page.getByRole('button', { name: 'Add text tool', exact: true }).click();
  await page.locator('.upper-canvas').click({ position: { x: 90, y: 110 } });
  await page.keyboard.type('Typed on the page');
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('button', { name: 'Your text here', exact: true })).toBeVisible();
  await page.keyboard.press('Control+Shift+z');
  await expect(page.getByRole('button', { name: 'Typed on the page', exact: true })).toBeVisible();
});

for (const kind of ['text', 'image'] as const) {
  test(`${kind} corner handles grow and shrink proportionally without modifiers`, async ({ page }) => {
    if (kind === 'text') await addText(page, 'Scale me');
    else await page.getByTestId('image-input').setInputFiles(imagePath);
    await expect(page.getByLabel('Width', { exact: true })).toBeVisible();
    // Preserve an existing non-square/non-uniform aspect ratio, too.
    await number(page, 'Width', 220);
    await page.getByLabel('Zoom level', { exact: true }).selectOption('100');
    const initial = (await project(page)).pages[0].objects.objects[0];
    for (const [xSide, ySide, dx, dy] of [[1, 1, 65, 20], [1, 0, -30, 12], [0, 0, -25, -10], [0, 1, 15, -8]]) {
      const before = (await project(page)).pages[0].objects.objects[0];
      const canvas = (await page.locator('.upper-canvas').boundingBox())!;
      const x = canvas.x + before.left + (xSide ? (before.width + before.strokeWidth) * before.scaleX + 5 : -5);
      const y = canvas.y + before.top + (ySide ? (before.height + before.strokeWidth) * before.scaleY + 5 : -5);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 8 });
      await page.mouse.up();
      const after = (await project(page)).pages[0].objects.objects[0];
      expect(after.scaleX).not.toBeCloseTo(before.scaleX, 2);
      expect(after.scaleX / before.scaleX).toBeCloseTo(after.scaleY / before.scaleY, 3);
      expect(after.width).toBe(initial.width);
      expect(after.height).toBe(initial.height);
      if (kind === 'text') expect(after.fontSize).toBe(initial.fontSize);
    }
    const scaled = (await project(page)).pages[0].objects.objects[0];
    await page.keyboard.press('Control+z');
    await expect(page.getByRole('button', { name: 'Redo (Ctrl+Y)', exact: true })).toBeEnabled();
    await page.keyboard.press('Control+y');
    expect((await project(page)).pages[0].objects.objects[0]).toEqual(scaled);
  });
}

test('shapes have editable color, stroke and fill and survive undo, reopening and PDF export', async ({ page }) => {
  await page.getByRole('button', { name: 'Shapes tool', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Shapes', exact: true })).toBeVisible();
  for (const name of ['check mark', 'x mark', 'rectangle', 'circle', 'triangle', 'diamond', 'arrow', 'line']) {
    await page.getByRole('button', { name: `Add ${name}`, exact: true }).click();
  }
  await expect(page.locator('.canvas-item-count')).toHaveText('8 items on page');
  await page.getByRole('button', { name: 'Circle', exact: true }).click();
  await page.getByRole('button', { name: 'Shape color #be5446', exact: true }).click();
  await number(page, 'Shape stroke width', 7);
  await page.getByLabel('Fill shape', { exact: true }).check();
  await page.getByRole('button', { name: 'Fill color #d5a247', exact: true }).click();
  await number(page, 'Rotation', 20);
  const saved = await project(page);
  expect(saved.pages[0].objects.objects.map((object: { shapeKind: string }) => object.shapeKind))
    .toEqual(['check', 'cross', 'rectangle', 'circle', 'triangle', 'diamond', 'arrow', 'line']);
  expect(saved.pages[0].objects.objects[3]).toMatchObject({ type: 'Path', stroke: '#be5446', strokeWidth: 7, fill: '#d5a247', angle: 20 });
  await page.keyboard.press('Control+z');
  expect((await project(page)).pages[0].objects.objects[3].angle).toBe(0);
  await page.keyboard.press('Control+y');
  const filename = path.join(fixtures, 'shapes.paperdesk');
  await writeFile(filename, JSON.stringify(await project(page)));
  await page.getByTestId('document-input').setInputFiles(filename);
  await expect(page.getByRole('button', { name: 'Circle', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Circle', exact: true }).click();
  await expect(page.getByLabel('Shape stroke width', { exact: true })).toHaveValue('7');
  await expect(page.getByLabel('Fill shape', { exact: true })).toBeChecked();
  expect((await project(page)).pages[0].objects).toEqual(saved.pages[0].objects);
  expect((await PDFDocument.load((await pdfDownload(page)).bytes)).getPageCount()).toBe(1);
  await page.getByRole('button', { name: 'Shapes tool', exact: true }).click();
  await page.screenshot({ path: path.join(fixtures, 'shapes-panel.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Add check mark', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: path.join(fixtures, 'shapes-mobile.png') });
});

test('Copy area captures the PDF and edits together at any zoom as a movable image', async ({ page }) => {
  await page.getByTestId('document-input').setInputFiles(deleteSourcePath);
  await expect(page.locator('.pdf-background')).toBeVisible({ timeout: 30000 });
  await page.getByLabel('Zoom level').selectOption('50');
  await page.getByRole('button', { name: 'Delete tool' }).click();
  await page.getByRole('button', { name: 'Delete color #4666ac' }).click();
  await dragArea(page, [100, 125], [140, 155]);
  const original = await project(page);
  await page.getByRole('button', { name: 'Copy area tool' }).click();
  await expect(page.getByRole('button', { name: 'Rectangle', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await dragArea(page, [200, 180], [40, 100]);
  await expect(page.locator('.copy-handle')).toHaveCount(8);
  expect((await project(page)).pages).toEqual(original.pages);
  await page.getByLabel('Zoom level').selectOption('75');
  await page.keyboard.press('Control+c');
  await expect(page.getByRole('heading', { name: 'Image settings' })).toBeVisible();
  await expect(page.locator('.copy-overlay')).toHaveCount(0);
  await expect(page.getByLabel('Width', { exact: true })).toHaveValue('160');
  await expect(page.getByLabel('Height', { exact: true })).toHaveValue('80');
  const layers = (await project(page)).pages[0].objects.objects;
  expect(layers).toHaveLength(2);
  expect(layers[0]).toEqual(original.pages[0].objects.objects[0]);
  const image = layers[1];
  expect(image.type).toBe('Image');
  expect(await copyPixels(page, image.src, [[.05, .5], [.32, .5], [.5, .5], [.8, .5]]))
    .toEqual([[255, 255, 255, 255], [0, 0, 0, 255], [70, 102, 172, 255], [0, 0, 0, 255]]);
  await page.keyboard.press('Control+z');
  await expect(page.locator('.canvas-item-count')).toHaveText('1 item on page');
  await page.keyboard.press('Control+y');
  await expect(page.locator('.canvas-item-count')).toHaveText('2 items on page');
  await dragArea(page, [140, 160], [340, 360]);
  await number(page, 'Width', 200);
  const saved = await project(page);
  const moved = saved.pages[0].objects.objects[1];
  expect(moved.left - image.left).toBeCloseTo(200, 0);
  expect(moved.top - image.top).toBeCloseTo(200, 0);
  expect(moved.width * moved.scaleX).toBeCloseTo(200, 1);
  await page.getByRole('button', { name: 'Add blank page' }).click();
  await page.keyboard.press('Control+v');
  await expect(page.locator('.canvas-item-count')).toHaveText('1 item on page');
  expect((await project(page)).pages[1].objects.objects[0].src).toBe(image.src);
  await page.getByTestId('document-input').setInputFiles({ name: 'copy.paperdesk', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(saved)) });
  await expect(page.locator('.canvas-item-count')).toHaveText('2 items on page');
  const exported = await pdfDownload(page);
  await page.getByTestId('document-input').setInputFiles({ name: 'copy.pdf', mimeType: 'application/pdf', buffer: exported.bytes });
  await expect(page.locator('.canvas-item-count')).toHaveText('0 items on page');
  expect(await backgroundPixels(page, 595.28, 841.89, [[120, 140], [360, 360], [420, 360]]))
    .toEqual([[70, 102, 172, 255], [70, 102, 172, 255], [0, 0, 0, 255]]);
});

test('Copy area keeps the original page pixels, including text edges, at 400% zoom', async ({ page }) => {
  await page.getByTestId('document-input').setInputFiles(sourcePath);
  await expect(page.locator('.pdf-background')).toBeVisible({ timeout: 30000 });
  const zoom = page.getByLabel('Zoom level');
  await zoom.selectOption('50');
  await page.getByRole('button', { name: 'Copy area tool' }).click();
  await dragArea(page, [50, 50], [370, 116]);
  await number(page, 'X position', 40);
  await number(page, 'Y position', 40);
  await zoom.selectOption('400');
  await page.keyboard.press('Control+c');
  await expect(page.getByRole('heading', { name: 'Image settings' })).toBeVisible();
  const copy = (await project(page)).pages[0].objects.objects[0];
  expect(copy.width * copy.scaleX).toBeCloseTo(320);
  expect(copy.height * copy.scaleY).toBeCloseTo(66);
  // This PDF's preview is rendered at two pixels per point, even when viewed at 400%.
  expect([copy.width, copy.height]).toEqual([640, 132]);
  const comparison = await page.locator('.pdf-background').evaluate(async (element, src) => {
    const original = element as HTMLImageElement;
    const image = new Image();
    image.src = src;
    await Promise.all([original.decode(), image.decode()]);
    const canvas = document.createElement('canvas');
    canvas.width = original.naturalWidth;
    canvas.height = original.naturalHeight;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(original, 0, 0);
    const expected = ctx.getImageData(80, 80, 640, 132).data;
    ctx.clearRect(0, 0, 640, 132);
    ctx.drawImage(image, 0, 0);
    const actual = ctx.getImageData(0, 0, 640, 132).data;
    return { containsText: expected.some((v) => v < 128), identical: expected.every((v, i) => v === actual[i]) };
  }, copy.src);
  expect(comparison).toEqual({ containsText: true, identical: true });
});

test('a copied boxed X keeps its exact strokes and clean margins after PDF export', async ({ page }) => {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([300, 400]);
  sheet.drawRectangle({ x: 81, y: 261, width: 18, height: 18, borderWidth: 1, borderColor: rgb(0, 0, 0) });
  for (const [from, to] of [[81, 99], [99, 81]]) {
    sheet.drawLine({ start: { x: from, y: 261 }, end: { x: to, y: 279 }, thickness: .65 });
  }
  await page.getByTestId('document-input').setInputFiles({ name: 'marks.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });
  await expect(page.locator('.pdf-background')).toBeVisible({ timeout: 30000 });
  await page.getByLabel('Zoom level').selectOption('200');
  await page.getByRole('button', { name: 'Copy area tool' }).click();
  await dragArea(page, [79, 119], [101, 141]);
  await page.keyboard.press('Control+c');
  await expect(page.getByRole('heading', { name: 'Image settings' })).toBeVisible();
  await number(page, 'X position', 79);
  await number(page, 'Y position', 59);
  const saved = await project(page);
  expect(saved.pages[0].objects.objects[0]).toMatchObject({ type: 'Image', width: 44, height: 44 });
  await page.getByTestId('document-input').setInputFiles({ name: 'marks.paperdesk', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(saved)) });
  await expect(page.getByRole('heading', { name: 'Image settings' })).toBeHidden();
  const exported = await pdfDownload(page);
  await page.getByTestId('document-input').setInputFiles({ name: 'saved.pdf', mimeType: 'application/pdf', buffer: exported.bytes });
  await expect(page.locator('.canvas-item-count')).toHaveText('0 items on page');
  // Check every channel of the mark and a white margin around it, at the original pixel density.
  const comparison = await page.locator('.pdf-background').evaluate(async (element) => {
    const image = element as HTMLImageElement;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    const original = ctx.getImageData(154, 234, 52, 52).data;
    const copy = ctx.getImageData(154, 114, 52, 52).data;
    return { containsInk: original.includes(0), identical: original.every((channel, i) => channel === copy[i]) };
  });
  expect(comparison).toEqual({ containsInk: true, identical: true });
});

test('copies drawn at 100% and 400% retain a monochrome scan’s source resolution on export', async ({ page }) => {
  // A 576 dpi, one-bit scan has four times the detail of the editor preview on each axis.
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([200, 260]);
  const width = 1600, height = 2080;
  const bits = Buffer.alloc(width * height / 8, 255);
  for (let y = 0; y < 144; y++) for (let x = 0; x < 144; x++) {
    if (Math.min(x, y, 143 - x, 143 - y) > 5 && Math.min(Math.abs(x - y), Math.abs(x + y - 143)) > 2) continue;
    const pixel = (y + 480) * width + x + 720;
    bits[pixel >> 3] &= ~(128 >> (pixel & 7));
  }
  const scan = doc.context.flateStream(bits, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 1, ColorSpace: 'DeviceGray',
  });
  const name = sheet.node.newXObject('Scan', doc.context.register(scan));
  sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(200, 0, 0, 260, 0, 0), drawObject(name), popGraphicsState());
  await page.getByTestId('document-input').setInputFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });
  await expect(page.locator('.pdf-background')).toBeVisible({ timeout: 30000 });
  for (const [zoom, top] of [['100', 100], ['400', 140]] as const) {
    await page.getByLabel('Zoom level').selectOption(zoom);
    await page.locator('.canvas-scroll').evaluate((area) => area.scrollTo(0, 0));
    await page.getByRole('button', { name: 'Copy area tool' }).click();
    await dragArea(page, [88, 58], [110, 80]);
    await page.keyboard.press('Control+c');
    await expect(page.getByRole('heading', { name: 'Image settings' })).toBeVisible();
    await number(page, 'X position', 88);
    await number(page, 'Y position', top);
  }
  await page.getByRole('button', { name: 'Add blank page' }).click();
  await page.keyboard.press('Control+v');
  await expect(page.getByRole('heading', { name: 'Image settings' })).toBeVisible();
  await number(page, 'X position', 88);
  await number(page, 'Y position', 58);
  const saved = await project(page);
  await page.getByTestId('document-input').setInputFiles({ name: 'scan.paperdesk', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(saved)) });
  await expect(page.getByRole('heading', { name: 'Image settings' })).toBeHidden();
  const exported = await pdfDownload(page);
  await writeFile(path.join(fixtures, 'copied-scan.pdf'), exported.bytes);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(exported.bytes) });
  try {
    const pdf = await task.promise;
    const output = await pdf.getPage(1);
    const viewport = output.getViewport({ scale: 8 });
    const factory = pdf.canvasFactory as { create(width: number, height: number): { context: CanvasRenderingContext2D } };
    const { context } = factory.create(viewport.width, viewport.height);
    await output.render({ canvas: context.canvas, canvasContext: context, viewport }).promise;
    const mark = (top: number): Uint8ClampedArray => context.getImageData(88 * 8, top * 8, 176, 176).data;
    const original = mark(58);
    expect(original.includes(0)).toBe(true);
    for (const top of [100, 140]) {
      const copy = mark(top);
      expect(original.filter((value, index) => value !== copy[index]).length).toBe(0);
    }
    const otherPage = await pdf.getPage(2);
    await otherPage.render({ canvas: context.canvas, canvasContext: context, viewport: otherPage.getViewport({ scale: 8 }) }).promise;
    const pasted = mark(58);
    expect(original.every((value, index) => value === pasted[index])).toBe(true);
    expect(mark(100).every((value) => value === 255)).toBe(true);
  } finally { await task.destroy(); }
});

test('PDF export preserves a rotated copy’s mask, opacity and stacking order', async ({ page }) => {
  await page.getByTestId('document-input').setInputFiles(deleteSourcePath);
  await expect(page.locator('.pdf-background')).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Delete tool' }).click();
  await page.getByRole('button', { name: 'Delete color #4666ac' }).click();
  await dragArea(page, [280, 180], [380, 340]);
  await page.getByRole('button', { name: 'Copy area tool' }).click();
  await page.getByRole('button', { name: 'Triangle', exact: true }).click();
  await dragArea(page, [100, 240], [220, 290]); // Inside the solid black block.
  await page.keyboard.press('Control+c');
  await expect(page.getByRole('heading', { name: 'Image settings' })).toBeVisible();
  await number(page, 'Width', 120);
  await number(page, 'Height', 60);
  await number(page, 'Rotation', 90);
  await number(page, 'X position', 360);
  await number(page, 'Y position', 200);
  await number(page, 'Opacity', 50);
  await page.getByRole('button', { name: 'Delete tool' }).click();
  await page.getByRole('button', { name: 'Delete color #be5446' }).click();
  await dragArea(page, [310, 250], [340, 270]);
  const exported = await pdfDownload(page);
  await page.getByTestId('document-input').setInputFiles({ name: 'layers.pdf', mimeType: 'application/pdf', buffer: exported.bytes });
  await expect(page.locator('.canvas-item-count')).toHaveText('0 items on page');
  const [corner, inside, front] = await backgroundPixels(page, 595.28, 841.89, [[345, 220], [319, 240], [325, 260]]);
  expect(corner).toEqual([70, 102, 172, 255]);
  expect(inside).toEqual([35, 51, 86, 255]);
  expect(front).toEqual([190, 84, 70, 255]);
});

test('Copy area can move, resize freely on all eight handles and mask a nonrectangular crop', async ({ page }) => {
  await page.getByLabel('Zoom level').selectOption('100');
  await page.getByRole('button', { name: 'Copy area tool' }).click();
  await page.getByRole('button', { name: 'Circle', exact: true }).click();
  await dragArea(page, [100, 100], [300, 200]);
  await dragArea(page, [200, 150], [220, 180]);
  const bounds = page.locator('.copy-bounds');
  const paper = (await page.locator('.paper-container').boundingBox())!;
  const moved = (await bounds.boundingBox())!;
  expect(Math.abs(moved.x - paper.x - 120)).toBeLessThan(1);
  expect(Math.abs(moved.y - paper.y - 130)).toBeLessThan(1);
  for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
    const box = (await page.locator(`.copy-handle[data-action="${handle}"]`).boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const before = (await bounds.boundingBox())!;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + (handle.includes('w') ? -10 : 10), y + (handle.includes('n') ? -4 : 4), { steps: 3 });
    await page.mouse.up();
    const after = (await bounds.boundingBox())!;
    expect(after.width - before.width).toBe(/[ew]/.test(handle) ? 10 : 0);
    expect(after.height - before.height).toBe(/[ns]/.test(handle) ? 4 : 0);
  }
  await expect(page.getByRole('button', { name: 'Undo (Ctrl+Z)' })).toBeDisabled();
  await page.screenshot({ path: path.join(fixtures, 'copy-area.png') });
  await expect(page.getByLabel('Width', { exact: true })).toHaveValue('260');
  await number(page, 'Width', 250);
  await page.getByRole('button', { name: 'Copy selection' }).click();
  await expect(page.getByRole('heading', { name: 'Image settings' })).toBeVisible();
  await expect(page.getByLabel('Width', { exact: true })).toHaveValue('250');
  await expect(page.getByLabel('Height', { exact: true })).toHaveValue('124');
  const image = (await project(page)).pages[0].objects.objects[0];
  expect(await copyPixels(page, image.src, [[.02, .02], [.5, .5], [.98, .98]]))
    .toEqual([[0, 0, 0, 0], [255, 255, 255, 255], [0, 0, 0, 0]]);
});

test('empty or cancelled copy areas never become items and do not follow page changes', async ({ page }) => {
  await page.keyboard.press('c');
  const button = page.getByRole('button', { name: 'Copy selection' });
  await page.locator('.copy-overlay').click();
  await page.keyboard.press('Control+c');
  await expect(button).toBeDisabled();
  await dragArea(page, [150, 180], [-20, -20]);
  await expect(page.locator('.copy-bounds')).toHaveCSS('left', '0px');
  await expect(page.locator('.copy-bounds')).toHaveCSS('top', '0px');
  await page.getByRole('button', { name: 'Add blank page' }).click();
  await expect(button).toBeDisabled();
  await dragArea(page, [100, 110], [180, 200]);
  await page.keyboard.press('Escape');
  await expect(page.locator('.copy-overlay')).toHaveCount(0);
  for (const item of (await project(page)).pages) expect(item.objects.objects).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Copy area tool' }).click();
  await expect(page.getByRole('button', { name: 'Diamond', exact: true })).toBeInViewport();
  await expect(button).toBeInViewport();
  await page.screenshot({ path: path.join(fixtures, 'copy-area-mobile.png') });
});

test('copy, cut and repeated paste offset text assets and participate in history', async ({ page }) => {
  await addText(page, 'Copy me שלום');
  await number(page, 'Rotation', 12);
  const original = (await project(page)).pages[0].objects.objects[0];
  await page.keyboard.press('Control+c');
  await page.keyboard.press('ArrowRight');
  for (const count of [2, 3]) {
    await page.keyboard.press('Control+v');
    await expect(page.locator('.canvas-item-count')).toHaveText(`${count} items on page`);
  }
  const pasted = (await project(page)).pages[0].objects.objects;
  for (const index of [1, 2]) {
    expect(pasted[index]).toEqual({ ...original, left: original.left + index * 20, top: original.top + index * 20 });
  }
  await page.keyboard.press('Control+x');
  await expect(page.locator('.canvas-item-count')).toHaveText('2 items on page');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.canvas-item-count')).toHaveText('3 items on page');
  await page.keyboard.press('Control+y');
  await expect(page.locator('.canvas-item-count')).toHaveText('2 items on page');
  await page.keyboard.press('Control+v');
  await expect(page.locator('.canvas-item-count')).toHaveText('3 items on page');
  expect((await project(page)).pages[0].objects.objects[2])
    .toEqual({ ...original, left: original.left + 60, top: original.top + 60 });
  await page.keyboard.press('Control+z');
  await expect(page.locator('.canvas-item-count')).toHaveText('2 items on page');
});

test('copying transformed selections keeps image and shape layout across pages and duplicate preserves the clipboard', async ({ page }) => {
  await page.getByTestId('image-input').setInputFiles(imagePath);
  await expect(page.getByRole('heading', { name: 'Image settings' })).toBeVisible();
  await page.getByRole('button', { name: 'Shapes tool', exact: true }).click();
  await page.getByRole('button', { name: 'Add check mark', exact: true }).click();
  await page.keyboard.press('Control+a');
  await number(page, 'Rotation', 18);
  await number(page, 'Width', 300);
  const originals = (await project(page)).pages[0].objects.objects;
  await page.keyboard.press('Control+c');
  await page.getByRole('button', { name: 'Add blank page', exact: true }).click();
  await page.keyboard.press('Control+v');
  await expect(page.locator('.canvas-item-count')).toHaveText('2 items on page');
  const copies = (await project(page)).pages[1].objects.objects;
  for (let index = 0; index < 2; index++) {
    expect(copies[index]).toMatchObject({
      type: originals[index].type, angle: originals[index].angle,
      left: expect.closeTo(originals[index].left + 20, 3), top: expect.closeTo(originals[index].top + 20, 3),
      scaleX: expect.closeTo(originals[index].scaleX, 3), scaleY: expect.closeTo(originals[index].scaleY, 3),
    });
  }
  expect(copies[0].src).toBe(originals[0].src);
  expect(copies[1].shapeKind).toBe('check');
  await page.keyboard.press('Control+d');
  await expect(page.locator('.canvas-item-count')).toHaveText('4 items on page');
  const duplicated = (await project(page)).pages[1].objects.objects;
  expect(duplicated[2].left).toBeCloseTo(copies[0].left + 20, 3);
  expect(duplicated[3].top).toBeCloseTo(copies[1].top + 20, 3);
  await page.keyboard.press('Control+v');
  await expect(page.locator('.canvas-item-count')).toHaveText('6 items on page');
  const repasted = (await project(page)).pages[1].objects.objects;
  expect(repasted[4].left).toBeCloseTo(originals[0].left + 40, 3);
  expect(repasted[5].top).toBeCloseTo(originals[1].top + 40, 3);
  await page.keyboard.press('Control+x');
  await expect(page.locator('.canvas-item-count')).toHaveText('4 items on page');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.canvas-item-count')).toHaveText('6 items on page');
});

test('text fields retain native cut, paste and undo instead of copying assets', async ({ page }) => {
  await addText(page, 'Edit this text');
  const content = page.getByLabel('Text content', { exact: true });
  await content.focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+x');
  await expect(content).toHaveValue('');
  await page.keyboard.press('Control+v');
  await expect(content).toHaveValue('Edit this text');
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await page.keyboard.press('Control+z');
  await expect(content).toHaveValue('Edit this text');
  await expect(page.locator('.canvas-item-count')).toHaveText('1 item on page');
});

test('multiple PDF pages keep separate edits and survive editable project reopening', async ({ page }) => {
  await page.getByTestId('document-input').setInputFiles(sourcePath);
  await expect(page.getByRole('button', { name: 'Go to page 2', exact: true })).toBeEnabled();
  await addText(page, 'First page addition');
  await page.getByRole('button', { name: 'Go to page 2', exact: true }).click();
  await page.getByTestId('image-input').setInputFiles(imagePath);
  await expect(page.getByRole('heading', { name: 'Image settings' })).toBeVisible();
  await page.getByRole('button', { name: 'Add blank page', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Go to page 3', exact: true })).toBeVisible();
  await addText(page, 'Third page');
  const saved = await project(page);
  expect(saved.pages.map((item: { objects: { objects: unknown[] } }) => item.objects.objects.length)).toEqual([1, 1, 1]);
  const file = path.join(fixtures, 'reopen.paperdesk');
  await writeFile(file, JSON.stringify(saved));
  await page.getByTestId('document-input').setInputFiles(file);
  await expect(page.getByRole('button', { name: 'Go to page 3', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Go to page 1', exact: true }).click();
  await page.getByRole('button', { name: 'First page addition', exact: true }).click();
  await expect(page.getByLabel('Text content', { exact: true })).toHaveValue('First page addition');
  await page.getByRole('button', { name: 'Delete current page', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Go to page 3', exact: true })).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('button', { name: 'Go to page 3', exact: true })).toBeVisible();
  const pdf = await PDFDocument.load((await pdfDownload(page)).bytes);
  expect(pdf.getPageCount()).toBe(3);
});

test('export produces a PDF with the original text plus Hebrew and image overlays', async ({ page }) => {
  await page.getByTestId('document-input').setInputFiles(sourcePath);
  await expect(page.getByRole('button', { name: 'Go to page 2', exact: true })).toBeEnabled();
  await addText(page, 'שלום עולם');
  await page.getByRole('button', { name: 'עברית RTL', exact: true }).click();
  await page.getByTestId('image-input').setInputFiles(imagePath);
  await expect(page.getByRole('heading', { name: 'Image settings' })).toBeVisible();
  const exported = await pdfDownload(page);
  const doc = await PDFDocument.load(exported.bytes);
  expect(doc.getPageCount()).toBe(2);
  expect(doc.getPage(0).getSize().width).toBeCloseTo(595.28);
  const xobjects = doc.getPage(0).node.Resources()?.lookupMaybe((await import('pdf-lib')).PDFName.of('XObject'), (await import('pdf-lib')).PDFDict);
  expect(xobjects?.keys().length).toBeGreaterThan(0);
  const renderedFile = path.join(fixtures, 'exported.pdf');
  await writeFile(renderedFile, exported.bytes);
  await page.getByTestId('document-input').setInputFiles(renderedFile);
  await expect(page.getByRole('button', { name: 'Go to page 2', exact: true })).toBeEnabled();
  await expect(page.locator('.pdf-background')).toBeVisible();
  await expect(page.locator('.canvas-item-count')).toHaveText('0 items on page');
});

test('export preserves cropped and rotated PDF page geometry', async ({ page }) => {
  await page.getByTestId('document-input').setInputFiles(rotatedPath);
  await expect(page.getByRole('button', { name: 'Go to page 4', exact: true })).toBeEnabled();
  for (let index = 1; index <= 4; index++) {
    await page.getByRole('button', { name: `Go to page ${index}`, exact: true }).click();
    await addText(page, `Overlay ${index}`);
  }
  const exported = (await pdfDownload(page)).bytes;
  await writeFile(path.join(fixtures, 'rotated-export.pdf'), exported);
  const doc = await PDFDocument.load(exported);
  expect(doc.getPages().map((item) => item.getRotation().angle)).toEqual([0, 90, 180, 270]);
  for (const item of doc.getPages()) expect(item.getCropBox()).toEqual({ x: 30, y: 40, width: 600, height: 780 });
});

test('autosave restores editable content after a refresh', async ({ page }) => {
  await addText(page, 'Recovered שלום');
  await page.getByLabel('Text content', { exact: true }).fill('Recovered שלום without leaving the text field');
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: /^Recovered שלום/ })).toBeVisible();
  await page.getByRole('button', { name: /^Recovered שלום/ }).click();
  await expect(page.getByLabel('Text content', { exact: true })).toHaveValue('Recovered שלום without leaving the text field');
});

test('invalid imports report an error and keep the current document', async ({ page }) => {
  await addText(page, 'Keep this');
  await page.getByTestId('document-input').setInputFiles({ name: 'invalid.pdf', mimeType: 'application/pdf', buffer: Buffer.from('Not a PDF') });
  await expect(page.getByRole('alert')).toContainText('could not be opened');
  expect((await project(page)).pages[0].objects.objects[0].text).toBe('Keep this');
  const broken = await project(page);
  broken.pages[0].objects.objects[0].type = 'UnsupportedObject';
  await page.getByTestId('document-input').setInputFiles({ name: 'invalid.paperdesk', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(broken)) });
  await expect(page.getByRole('alert')).toContainText('could not be opened');
  expect((await project(page)).pages[0].objects.objects[0].text).toBe('Keep this');
});

test('all app resources stay local and the mobile layout remains usable', async ({ page, baseURL }) => {
  const external: string[] = [];
  page.on('request', (request) => { if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== baseURL) external.push(request.url()); });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Export PDF', exact: true })).toBeEnabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await addText(page, 'Mobile text');
  await expect(page.getByLabel('Text content', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(external).toEqual([]);
});

test('visible zoom buttons, percentage selection, and Fit page control the page view', async ({ page }) => {
  const zoom = page.getByLabel('Zoom level', { exact: true });
  await zoom.selectOption('100');
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect(zoom).toHaveValue('110');
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  await expect(zoom).toHaveValue('100');
  await zoom.selectOption('25');
  await expect(page.getByRole('button', { name: 'Zoom out', exact: true })).toBeDisabled();
  await zoom.selectOption('250');
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect(zoom).toHaveValue('260');
  await zoom.selectOption('350');
  await page.keyboard.down('Control');
  try { await page.mouse.wheel(0, -500); }
  finally { await page.keyboard.up('Control'); }
  await expect(zoom).toHaveValue('400');
  await expect(page.getByRole('button', { name: 'Zoom in', exact: true })).toBeDisabled();
  expect((await page.locator('.paper-container').boundingBox())!.width).toBeCloseTo(595.28 * 4, 1);
  const before = (await page.getByRole('group', { name: 'Page zoom', exact: true }).boundingBox())!;
  const area = (await page.locator('.canvas-scroll').boundingBox())!;
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  await page.mouse.wheel(0, 500);
  await expect.poll(() => page.locator('.canvas-scroll').evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const after = (await page.getByRole('group', { name: 'Page zoom', exact: true }).boundingBox())!;
  expect(after.y).toBe(before.y);
  await page.getByRole('button', { name: 'Fit page to workspace', exact: true }).click();
  expect(Number(await zoom.inputValue())).toBeLessThan(100);
  await page.screenshot({ path: path.join(fixtures, 'zoom-controls.png') });
});

test('Ctrl+mouse wheel zooms around the pointer without resizing the interface or document items', async ({ page }) => {
  await addText(page, 'Zoom keeps my size שלום');
  const original = await project(page);
  const zoom = page.getByLabel('Zoom level', { exact: true });
  await zoom.selectOption('100');
  const paper = (await page.locator('.paper-container').boundingBox())!;
  const pointer = { x: paper.x + 160, y: paper.y + 220 };
  const originalPoint = { x: (pointer.x - paper.x), y: (pointer.y - paper.y) };
  const originalInterface = await page.evaluate(() => ({ ratio: window.devicePixelRatio, width: document.querySelector('.app-header')!.getBoundingClientRect().width }));
  await page.mouse.move(pointer.x, pointer.y);
  await page.keyboard.down('Control');
  try { await page.mouse.wheel(0, -120); }
  finally { await page.keyboard.up('Control'); }
  await expect.poll(async () => Number(await zoom.inputValue())).toBeGreaterThan(100);
  const factor = Number(await zoom.inputValue()) / 100;
  const enlarged = (await page.locator('.paper-container').boundingBox())!;
  expect(enlarged.width).toBeGreaterThan(paper.width);
  expect(Math.abs((pointer.y - enlarged.y) / factor - originalPoint.y)).toBeLessThan(3);
  expect(await page.evaluate(() => ({ ratio: window.devicePixelRatio, width: document.querySelector('.app-header')!.getBoundingClientRect().width }))).toEqual(originalInterface);

  await page.keyboard.down('Control');
  try { await page.mouse.wheel(0, 120); }
  finally { await page.keyboard.up('Control'); }
  await expect(zoom).toHaveValue('100');
  await page.mouse.wheel(0, -2000);
  await expect.poll(() => page.locator('.canvas-scroll').evaluate((element) => element.scrollTop)).toBe(0);
  await page.mouse.wheel(0, 160);
  await expect.poll(() => page.locator('.canvas-scroll').evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(zoom).toHaveValue('100');
  const unchanged = await project(page);
  expect(unchanged.pages).toEqual(original.pages);
});
