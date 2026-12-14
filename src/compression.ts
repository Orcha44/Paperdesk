import {
  PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, decodePDFRawStream,
} from 'pdf-lib';

export const COMPRESSION_OPTIONS = [
  { id: 'original', label: 'Original', description: 'Keep the original quality', dpi: 0, quality: 1 },
  { id: 'low', label: 'Low', description: 'Gentle compression · sharper images', dpi: 180, quality: .85 },
  { id: 'medium', label: 'Medium', description: 'A balance of size and image quality', dpi: 120, quality: .65 },
  { id: 'high', label: 'High', description: 'Smallest size · softer images', dpi: 84, quality: .42 },
] as const;

export type CompressionLevel = typeof COMPRESSION_OPTIONS[number]['id'];
export type CompressionEstimates = Record<CompressionLevel, number>;
type CompressedLevel = Exclude<CompressionLevel, 'original'>;
type ImageStream = { ref: PDFRef; stream: PDFRawStream; width: number; height: number; channels: number; jpeg: boolean; masked: boolean };

export function isCompressionLevel(value: unknown): value is CompressionLevel {
  return COMPRESSION_OPTIONS.some((option) => option.id === value);
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function compressionSaving(bytes: number, original: number): number {
  const percent = Math.max(0, (1 - bytes / original) * 100);
  return percent >= 99 ? Math.min(99.9, Math.round(percent * 10) / 10) : Math.round(percent);
}

const name = (value: string) => PDFName.of(value);
const number = (dict: PDFDict, key: string, fallback = 0) => {
  const value = dict.lookup(name(key));
  return value instanceof PDFNumber ? value.asNumber() : fallback;
};

function hasDefaultRange(range: unknown, channels: number) {
  if (range === undefined) return true;
  if (!(range instanceof PDFArray) || range.size() !== 2 * channels) return false;
  for (let i = 0; i < range.size(); i++) {
    const value = range.lookup(i);
    if (!(value instanceof PDFNumber) || value.asNumber() !== i % 2) return false;
  }
  return true;
}

function isRgbProfile(color: unknown, profiles: Map<PDFRawStream, boolean>) {
  if (!(color instanceof PDFArray) || color.size() !== 2 || color.lookup(0) !== name('ICCBased')) return false;
  const profile = color.lookup(1);
  if (!(profile instanceof PDFRawStream) || number(profile.dict, 'N') !== 3
    || !hasDefaultRange(profile.dict.lookup(name('Range')), 3)) return false;

  // Scanners often share one ICC profile across all pages. Three components
  // can also mean Lab, so check the profile's data color space before encoding.
  if (!profiles.has(profile)) {
    try {
      const header = new TextDecoder('ascii').decode(decodePDFRawStream(profile).getBytes(40));
      profiles.set(profile, header.slice(16, 20) === 'RGB ' && header.slice(36, 40) === 'acsp');
    } catch { profiles.set(profile, false); }
  }
  return profiles.get(profile);
}

function images(document: PDFDocument): ImageStream[] {
  const objects = document.context.enumerateIndirectObjects();
  const masks = new Set<unknown>();
  const profiles = new Map<PDFRawStream, boolean>();
  for (const [, object] of objects) {
    if (!(object instanceof PDFRawStream)) continue;
    for (const key of ['SMask', 'Mask']) masks.add(document.context.lookup(object.dict.get(name(key))));
  }
  return objects.flatMap(([ref, stream]) => {
    if (!(stream instanceof PDFRawStream) || masks.has(stream)) return [];
    const dict = stream.dict;
    if (dict.lookup(name('Subtype')) !== name('Image') || number(dict, 'BitsPerComponent') !== 8
      || (dict.has(name('ImageMask')) && dict.lookup(name('ImageMask')) !== PDFBool.False) || dict.has(name('Mask'))
      || number(dict, 'SMaskInData') || dict.has(name('Alternates'))) return [];
    const color = dict.lookup(name('ColorSpace'));
    const channels = color === name('DeviceRGB') || isRgbProfile(color, profiles) ? 3 : color === name('DeviceGray') ? 1 : 0;
    const width = number(dict, 'Width');
    const height = number(dict, 'Height');
    // Leave unusual color spaces, bit depths, and very large images intact.
    if (!channels || !hasDefaultRange(dict.lookup(name('Decode')), channels)
      || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
      || width * height > 24_000_000 || stream.contents.length < 1024) return [];
    const filter = dict.lookup(name('Filter'));
    const encoding = filter instanceof PDFArray && filter.size() === 1 ? filter.lookup(0) : filter;
    if (encoding && encoding !== name('DCTDecode') && encoding !== name('FlateDecode')) return [];
    return [{ ref, stream, width, height, channels, jpeg: encoding === name('DCTDecode'), masked: dict.has(name('SMask')) }];
  }).sort((a, b) => b.stream.contents.length - a.stream.contents.length);
}

function rawPixels(image: ImageStream): Uint8Array | null {
  const { stream, width, height, channels } = image;
  const bytes = decodePDFRawStream(stream).decode();
  let params = stream.dict.lookup(name('DecodeParms'));
  if (params instanceof PDFArray) params = params.lookup(0);
  const predictor = params instanceof PDFDict ? number(params, 'Predictor', 1) : 1;
  const stride = width * channels;
  if (predictor === 1) return bytes.length === stride * height ? bytes : null;
  if (!(params instanceof PDFDict) || number(params, 'Columns', 1) !== width
    || number(params, 'Colors', 1) !== channels || number(params, 'BitsPerComponent', 8) !== 8) return null;
  if (predictor === 2) {
    if (bytes.length !== stride * height) return null;
    const pixels = bytes.slice();
    for (let row = 0; row < height; row++) for (let x = channels; x < stride; x++) {
      const offset = row * stride + x;
      pixels[offset] = (pixels[offset] + pixels[offset - channels]) & 255;
    }
    return pixels;
  }
  if (predictor < 10 || predictor > 15 || bytes.length !== (stride + 1) * height) return null;
  const pixels = new Uint8Array(stride * height);
  for (let row = 0; row < height; row++) {
    const filter = bytes[row * (stride + 1)];
    if (filter > 4) return null;
    for (let x = 0; x < stride; x++) {
      const offset = row * stride + x;
      const left = x >= channels ? pixels[offset - channels] : 0;
      const up = row ? pixels[offset - stride] : 0;
      const corner = row && x >= channels ? pixels[offset - stride - channels] : 0;
      const p = left + up - corner;
      const paeth = Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - corner)
        ? left : Math.abs(p - up) <= Math.abs(p - corner) ? up : corner;
      const prediction = filter === 1 ? left : filter === 2 ? up : filter === 3 ? Math.floor((left + up) / 2) : filter === 4 ? paeth : 0;
      pixels[offset] = (bytes[row * (stride + 1) + 1 + x] + prediction) & 255;
    }
  }
  return pixels;
}

async function imageCanvas(image: ImageStream): Promise<HTMLCanvasElement | null> {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) return null;
  if (image.jpeg) {
    const bitmap = await createImageBitmap(new Blob([image.stream.contents.slice().buffer], { type: 'image/jpeg' }),
      { imageOrientation: 'none', colorSpaceConversion: 'none' });
    try {
      if (bitmap.width !== image.width || bitmap.height !== image.height) return null;
      context.drawImage(bitmap, 0, 0);
    } finally { bitmap.close(); }
  } else {
    const pixels = rawPixels(image);
    if (!pixels) return null;
    const data = context.createImageData(image.width, image.height);
    for (let pixel = 0; pixel < image.width * image.height; pixel++) {
      const source = pixel * image.channels;
      data.data[pixel * 4] = pixels[source];
      data.data[pixel * 4 + 1] = pixels[source + (image.channels === 3 ? 1 : 0)];
      data.data[pixel * 4 + 2] = pixels[source + (image.channels === 3 ? 2 : 0)];
      data.data[pixel * 4 + 3] = 255;
    }
    context.putImageData(data, 0, 0);
  }
  return canvas;
}

async function encode(canvas: HTMLCanvasElement, image: ImageStream, level: CompressedLevel, pagePoints: number) {
  const preset = COMPRESSION_OPTIONS.find((option) => option.id === level)!;
  const longest = Math.min(4096, Math.max(64, Math.ceil(pagePoints * preset.dpi / 72)));
  // A soft mask may be shared by several images. Keep its dimensions and reference intact.
  const scale = image.masked ? 1 : Math.min(1, longest / Math.max(image.width, image.height));
  const resized = document.createElement('canvas');
  resized.width = Math.max(1, Math.round(image.width * scale));
  resized.height = Math.max(1, Math.round(image.height * scale));
  try {
    const context = resized.getContext('2d', { alpha: false })!;
    context.imageSmoothingQuality = 'high';
    context.drawImage(canvas, 0, 0, resized.width, resized.height);
    const blob = await new Promise<Blob | null>((resolve) => resized.toBlob(resolve, 'image/jpeg', preset.quality));
    if (!blob || blob.size + 128 >= image.stream.contents.length) return null;
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width: resized.width, height: resized.height };
  } finally { resized.width = resized.height = 0; }
}

const yieldToEditor = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function estimatePdfCompression(bytes: Uint8Array, pagePoints: number, signal: AbortSignal): Promise<CompressionEstimates> {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  signal.throwIfAborted();
  const candidates = images(document);
  const estimates: CompressionEstimates = { original: bytes.length, low: bytes.length, medium: bytes.length, high: bytes.length };
  const savings = { low: 0, medium: 0, high: 0 };
  let sampled = 0;
  // Sample the largest images; estimates stay quick even for long scanned documents.
  for (const image of candidates.slice(0, 3)) {
    signal.throwIfAborted();
    let canvas: HTMLCanvasElement | null = null;
    try {
      canvas = await imageCanvas(image);
      if (canvas) {
        sampled += image.stream.contents.length;
        for (const level of ['low', 'medium', 'high'] as const) {
          signal.throwIfAborted();
          const encoded = await encode(canvas, image, level, pagePoints);
          if (encoded) savings[level] += image.stream.contents.length - encoded.bytes.length;
        }
      }
    } catch { signal.throwIfAborted(); }
    finally { if (canvas) canvas.width = canvas.height = 0; }
    await yieldToEditor();
  }
  const total = candidates.reduce((sum, image) => sum + image.stream.contents.length, 0);
  for (const level of ['low', 'medium', 'high'] as const) {
    estimates[level] = Math.max(1, Math.round(bytes.length - (sampled ? total * savings[level] / sampled : 0)));
  }
  return estimates;
}

export async function compressPdf(bytes: Uint8Array, level: CompressionLevel, pagePoints: number, onProgress: (done: number, total: number) => void): Promise<Uint8Array> {
  if (level === 'original') return bytes;
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const candidates = images(document);
  let changed = false;
  for (const [index, image] of candidates.entries()) {
    onProgress(index + 1, candidates.length);
    let canvas: HTMLCanvasElement | null = null;
    try {
      canvas = await imageCanvas(image);
      const encoded = canvas && await encode(canvas, image, level, pagePoints);
      if (encoded) {
        const dict = image.stream.dict.clone(document.context);
        dict.set(name('Filter'), name('DCTDecode'));
        // Canvas writes a three-component JPEG. Keep the source RGB profile and
        // only change the color space when expanding grayscale to RGB.
        if (image.channels === 1) dict.set(name('ColorSpace'), name('DeviceRGB'));
        dict.set(name('Width'), PDFNumber.of(encoded.width));
        dict.set(name('Height'), PDFNumber.of(encoded.height));
        dict.set(name('Length'), PDFNumber.of(encoded.bytes.length));
        dict.delete(name('Decode'));
        dict.delete(name('DecodeParms'));
        document.context.assign(image.ref, PDFRawStream.of(dict, encoded.bytes));
        changed = true;
      }
    } catch { /* Keep an image intact if its encoding is unsupported or cannot be decoded. */ }
    finally { if (canvas) canvas.width = canvas.height = 0; }
    await yieldToEditor();
  }
  if (!changed) return bytes;
  const compressed = await document.save();
  return compressed.length < bytes.length ? compressed : bytes;
}
