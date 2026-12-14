import { test, expect, type Page } from '@playwright/test';
import {
  PDFArray, PDFDocument, PDFName, PDFRawStream, concatTransformationMatrix, decodePDFRawStream,
  degrees, drawObject, popGraphicsState, pushGraphicsState, rgb,
} from 'pdf-lib';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const fixtures = path.resolve('tests/.generated/compression');
const sourcePath = path.join(fixtures, 'scan.pdf');
const textPath = path.join(fixtures, 'text.pdf');

function pageContent(document: PDFDocument, index: number) {
  const contents = document.getPage(index).node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => document.context.lookup(ref)) : [contents];
  return streams.map((stream) => stream instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(stream).decode()).toString('hex') : '');
}

async function downloadPdf(page: Page) {
  const next = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
  return readFile((await (await next).path())!);
}

test.beforeAll(async () => {
  await mkdir(fixtures, { recursive: true });
  const document = await PDFDocument.create();
  const width = 1500, height = 2000;
  const pixels = new Uint8Array(width * height * 3);
  let seed = 42;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const offset = (y * width + x) * 3;
    const noise = (seed >>> 24) % 24;
    pixels[offset] = 60 + Math.floor(x / 12) + noise;
    pixels[offset + 1] = 80 + Math.floor(y / 22) + noise;
    pixels[offset + 2] = 120 + noise;
  }
  const scan = document.context.register(document.context.flateStream(pixels, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
  }));
  for (const angle of [0, 90]) {
    const page = document.addPage([660, 860]);
    page.setCropBox(30, 40, 600, 780);
    page.setRotation(degrees(angle));
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(600, 0, 0, 780, 30, 40),
      drawObject(page.node.newXObject('Scan', scan)), popGraphicsState());
    page.drawText('Searchable original text', { x: 65, y: 760, size: 24, color: rgb(0, 0, 0) });
  }
  await writeFile(sourcePath, await document.save());
  const text = await PDFDocument.create();
  text.addPage().drawText('A small PDF with searchable text', { x: 50, y: 750, size: 24 });
  await writeFile(textPath, await text.save());
});

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Export PDF', exact: true })).toBeEnabled();
});

test('compression presets reduce image PDFs, preserve PDF text and geometry, and estimate the resulting sizes', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.getByTestId('document-input').setInputFiles(sourcePath);
  await expect(page.getByRole('button', { name: 'Go to page 2', exact: true })).toBeEnabled();
  const original = await readFile(sourcePath);
  expect(await downloadPdf(page)).toEqual(original);
  await page.getByRole('button', { name: 'Compress tool', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Original compression', exact: true })).toBeChecked();
  await expect(page.getByTestId('compression-estimate-high')).toContainText('~');
  await page.screenshot({ path: path.join(fixtures, 'compression-desktop.png') });
  const source = await PDFDocument.load(original);
  const sizes = [original.length];
  for (const level of ['low', 'medium', 'high']) {
    const label = level[0].toUpperCase() + level.slice(1);
    const estimate = await page.getByTestId(`compression-estimate-${level}`).innerText();
    const [, amount, unit] = estimate.match(/~ ([\d.]+) (B|KB|MB)/)!;
    const estimatedBytes = Number(amount) * (unit === 'MB' ? 1024 * 1024 : unit === 'KB' ? 1024 : 1);
    await page.getByRole('radio', { name: `${label} compression`, exact: true }).check();
    const bytes = await downloadPdf(page);
    await writeFile(path.join(fixtures, `${level}.pdf`), bytes);
    sizes.push(bytes.length);
    expect(bytes.length).toBeLessThan(original.length * .5);
    expect(Math.abs(bytes.length - estimatedBytes) / bytes.length).toBeLessThan(.15);
    const compressed = await PDFDocument.load(bytes);
    expect(compressed.getPageCount()).toBe(2);
    for (let index = 0; index < 2; index++) {
      expect(compressed.getPage(index).getRotation().angle).toBe(source.getPage(index).getRotation().angle);
      expect(compressed.getPage(index).getCropBox()).toEqual(source.getPage(index).getCropBox());
      expect(pageContent(compressed, index)).toEqual(pageContent(source, index));
    }
  }
  expect(sizes[1]).toBeGreaterThan(sizes[2]);
  expect(sizes[2]).toBeGreaterThan(sizes[3]);
  console.log(`Compression fixture: original ${sizes[0]}, low ${sizes[1]}, medium ${sizes[2]}, high ${sizes[3]} bytes`);
  await page.getByRole('radio', { name: 'Original compression', exact: true }).check();
  expect(await downloadPdf(page)).toEqual(original);
  await page.getByTestId('document-input').setInputFiles(path.join(fixtures, 'high.pdf'));
  await expect(page.getByRole('button', { name: 'Go to page 2', exact: true })).toBeEnabled();
  const colors = await page.locator('.pdf-background').evaluate(async (element) => {
    const image = element as HTMLImageElement;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  });
  expect(colors[0]).toBeGreaterThan(70);
  expect(colors[1]).toBeGreaterThan(80);
  expect(colors[2]).toBeGreaterThan(100);
  expect(colors[3]).toBe(255);
  expect(errors).toEqual([]);
});

test('text-only PDFs never grow and compression settings survive project saving and recovery', async ({ page }) => {
  await page.getByTestId('document-input').setInputFiles(textPath);
  await expect(page.getByText('Document opened. Make it yours.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Compress tool', exact: true }).click();
  await expect(page.getByTestId('compression-estimate-high')).toContainText('~ 0% smaller');
  await page.getByRole('radio', { name: 'High compression', exact: true }).check();
  expect(await downloadPdf(page)).toEqual(await readFile(textPath));
  const saved = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  const projectBytes = await readFile((await (await saved).path())!);
  const project = JSON.parse(projectBytes.toString());
  expect(project.compression).toBe('high');
  expect(Buffer.from(project.sourcePdf, 'base64')).toEqual(await readFile(textPath));
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Compress tool', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Compress tool', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'High compression', exact: true })).toBeChecked();
  await page.getByTestId('document-input').setInputFiles(textPath);
  await expect(page.getByRole('button', { name: 'Compress tool', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Compress tool', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Original compression', exact: true })).toBeChecked();
  await page.getByTestId('document-input').setInputFiles({ name: 'saved.paperdesk', mimeType: 'application/json', buffer: projectBytes });
  await expect(page.getByRole('button', { name: 'Compress tool', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Compress tool', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'High compression', exact: true })).toBeChecked();
});

async function noisyJpeg(page: Page, width: number, height: number) {
  const base64 = await page.evaluate(({ width, height }) => {
    const canvas = window.document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d')!;
    const data = context.createImageData(width, height);
    let seed = 58;
    for (let index = 0; index < width * height; index++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = (seed >>> 24) % 30;
      data.data.set([100 + noise, 130 + noise, 160 + noise, 255], index * 4);
    }
    context.putImageData(data, 0, 0);
    return canvas.toDataURL('image/jpeg', 1).split(',')[1];
  }, { width, height });
  return Buffer.from(base64, 'base64');
}

test('scanned pages with a shared RGB profile shrink without losing their color space', async ({ page }) => {
  const document = await PDFDocument.create();
  const { context } = document;
  const width = 420, height = 560;
  const jpeg = await noisyJpeg(page, width, height);
  // Use the sRGB profile from Chrome's JPEG APP2 segment as the scanner's PDF profile.
  const marker = jpeg.indexOf('ICC_PROFILE\0');
  expect(marker).toBeGreaterThan(0);
  const start = marker + 14;
  const icc = jpeg.subarray(start, start + jpeg.readUInt32BE(start));
  const profile = context.register(context.flateStream(icc, { N: 3, Alternate: 'DeviceRGB' }));
  const color = context.register(context.obj(['ICCBased', profile]));
  const addScan = (extra: Record<string, unknown> = {}) => {
    const ref = context.register(context.stream(jpeg, {
      Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 8,
      Filter: 'DCTDecode', ColorSpace: color, ...extra,
    }));
    const sheet = document.addPage([width, height]);
    sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(width, 0, 0, height, 0, 0),
      drawObject(sheet.node.newXObject('Scan', ref)), popGraphicsState());
    return ref;
  };
  const scans = [addScan(), addScan({ ImageMask: false, Decode: [0, 1, 0, 1, 0, 1] })];
  const inverted = addScan({ Decode: [1, 0, 1, 0, 1, 0] });
  const original = await document.save();
  await page.getByTestId('document-input').setInputFiles({ name: 'scans.pdf', mimeType: 'application/pdf', buffer: Buffer.from(original) });
  await expect(page.getByRole('button', { name: 'Go to page 3', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Compress tool', exact: true }).click();
  const estimate = page.getByTestId('compression-estimate-medium');
  await expect(estimate).toContainText('KB');
  const kb = Number((await estimate.innerText()).match(/~ ([\d.]+) KB/)![1]);
  await page.getByRole('radio', { name: 'Medium compression', exact: true }).check();
  const bytes = await downloadPdf(page);
  expect(bytes.length).toBeLessThan(original.length * .5);
  expect(Math.abs(kb * 1024 - bytes.length)).toBeLessThan(2048);
  const output = await PDFDocument.load(bytes);
  for (const ref of scans) {
    const image = output.context.lookup(ref) as PDFRawStream;
    expect(image.contents.length).toBeLessThan(jpeg.length * .25);
    expect(image.dict.get(PDFName.of('ColorSpace'))).toBe(color);
  }
  expect(output.context.lookup(color, PDFArray).get(1)).toBe(profile);
  const savedProfile = output.context.lookup(profile) as PDFRawStream;
  expect(Buffer.from(decodePDFRawStream(savedProfile).decode()).equals(icc)).toBe(true);
  const untouched = output.context.lookup(inverted) as PDFRawStream;
  expect(Buffer.from(untouched.contents).equals(jpeg)).toBe(true);
});

test('JPEG, grayscale, PNG predictors, and transparent images keep their appearance after compression', async ({ page }) => {
  const document = await PDFDocument.create();
  const width = 420, height = 560, stride = width * 3;
  const pixels = new Uint8Array(stride * height);
  let seed = 31;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const offset = (y * width + x) * 3;
    const noise = (seed >>> 24) % 30;
    pixels[offset] = 70 + Math.floor(x / 4) + noise;
    pixels[offset + 1] = 90 + Math.floor(y / 8) + noise;
    pixels[offset + 2] = 120 + noise;
  }
  const addImage = (data: Uint8Array, extra: Record<string, unknown> = {}) => {
    const stream = document.context.flateStream(data, {
      Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, ...extra,
    });
    const ref = document.context.register(stream);
    const page = document.addPage([600, 800]);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(600, 0, 0, 800, 0, 0),
      drawObject(page.node.newXObject('Image', ref)), popGraphicsState());
    return stream;
  };
  const pngPredictor = new Uint8Array((stride + 1) * height);
  const tiffPredictor = new Uint8Array(pixels.length);
  for (let y = 0; y < height; y++) {
    const filter = y % 5;
    pngPredictor[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x++) {
      const offset = y * stride + x;
      const left = x >= 3 ? pixels[offset - 3] : 0;
      const up = y ? pixels[offset - stride] : 0;
      const corner = y && x >= 3 ? pixels[offset - stride - 3] : 0;
      const p = left + up - corner;
      const candidates = [left, up, corner];
      const distances = candidates.map((candidate) => Math.abs(p - candidate));
      const paeth = candidates[distances.indexOf(Math.min(...distances))];
      const prediction = [0, left, up, Math.floor((left + up) / 2), paeth][filter];
      pngPredictor[y * (stride + 1) + x + 1] = (pixels[offset] - prediction + 256) % 256;
      tiffPredictor[offset] = (pixels[offset] - left + 256) % 256;
    }
  }
  addImage(pngPredictor, { DecodeParms: { Predictor: 15, Colors: 3, Columns: width, BitsPerComponent: 8 } });
  const tiff = addImage(tiffPredictor, { DecodeParms: [{ Predictor: 2, Colors: 3, Columns: width, BitsPerComponent: 8 }] });
  tiff.dict.set(PDFName.of('Filter'), document.context.obj(['FlateDecode']));
  addImage(Uint8Array.from({ length: width * height }, (_, index) => pixels[index * 3]), { ColorSpace: 'DeviceGray', Decode: [0, 1] });
  const alpha = Uint8Array.from({ length: width * height }, (_, index) => index % width < 60 ? 0 : 135);
  const mask = document.context.register(document.context.flateStream(alpha, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Decode: [0, 1],
  }));
  addImage(pixels, { SMask: mask });
  const jpeg = await document.embedJpg(await noisyJpeg(page, width, height));
  document.addPage([600, 800]).drawImage(jpeg, { x: 0, y: 0, width: 600, height: 800 });
  const original = await document.save();
  await page.getByTestId('document-input').setInputFiles({ name: 'encodings.pdf', mimeType: 'application/pdf', buffer: Buffer.from(original) });
  await expect(page.getByRole('button', { name: 'Go to page 5', exact: true })).toBeEnabled();
  const samplePages = async () => {
    const samples: number[][] = [];
    for (let index = 1; index <= 5; index++) {
      await page.getByRole('button', { name: `Go to page ${index}`, exact: true }).click();
      await expect(page.getByRole('button', { name: 'Export PDF', exact: true })).toBeEnabled();
      samples.push(await page.locator('.pdf-background').evaluate(async (element) => {
        const image = element as HTMLImageElement;
        await image.decode();
        const canvas = window.document.createElement('canvas');
        canvas.width = canvas.height = 4;
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0, 4, 4);
        return [...context.getImageData(0, 0, 4, 4).data];
      }));
    }
    return samples;
  };
  const before = await samplePages();
  await page.getByRole('button', { name: 'Compress tool', exact: true }).click();
  await page.getByRole('radio', { name: 'High compression', exact: true }).check();
  const bytes = await downloadPdf(page);
  expect(bytes.length).toBeLessThan(original.length * .5);
  const compressed = await PDFDocument.load(bytes);
  expect(compressed.getPageCount()).toBe(5);
  const originalMask = document.context.lookup(mask) as PDFRawStream;
  const compressedMask = compressed.context.lookup(mask) as PDFRawStream;
  expect(compressedMask.contents).toEqual(originalMask.contents);
  await page.getByTestId('document-input').setInputFiles({ name: 'encodings-compressed.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByRole('button', { name: 'Go to page 5', exact: true })).toBeEnabled();
  const after = await samplePages();
  for (let index = 0; index < 5; index++) {
    expect(Math.max(...before[index].map((value, channel) => Math.abs(value - after[index][channel])))).toBeLessThan(16);
  }
});

test('compression controls fit a narrow screen and estimates update after document edits', async ({ page }) => {
  await page.getByRole('button', { name: 'Compress tool', exact: true }).click();
  await expect(page.getByTestId('compression-estimate-original')).toContainText('~');
  const before = await page.getByTestId('compression-estimate-original').innerText();
  await page.getByRole('button', { name: 'Add text tool', exact: true }).click();
  await page.locator('.upper-canvas').click({ position: { x: 90, y: 110 } });
  await page.getByLabel('Text content', { exact: true }).fill('A newly edited document שלום');
  await page.getByRole('button', { name: 'Compress tool', exact: true }).click();
  await expect(page.getByTestId('compression-estimate-original')).toContainText('~');
  expect(await page.getByTestId('compression-estimate-original').innerText()).not.toBe(before);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('radio', { name: 'High compression', exact: true }).check();
  await expect(page.getByRole('radio', { name: 'High compression', exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: path.join(fixtures, 'compression-mobile.png') });
  await page.getByRole('button', { name: 'Show pages', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Compress tool', exact: true })).toHaveAttribute('aria-pressed', 'false');
});
