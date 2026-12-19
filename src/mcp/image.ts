/*
 * Covers, crops and shrinks PNG and JPEG images, in plain JavaScript: an installed plugin has no native modules. The
 * result is always encoded anew from the pixels, so it carries no metadata of the original (location, camera, author,
 * text chunks, thumbnails).
 */
import jpeg from 'jpeg-js';
import pngjs from 'pngjs';
import { message } from '../messages/message.js';
import { WorkflowError } from '../workflow/errors.js';

/** Pixels as RGBA, 4 bytes each, row by row. */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ImageFormat = 'png' | 'jpeg';

export interface RedactOptions {
  boxes?: readonly Box[];
  /** Red, green, blue. */
  color?: readonly [number, number, number];
  crop?: Box;
  maxWidth?: number;
  format: ImageFormat;
}

export interface RedactResult {
  bytes: Uint8Array;
  sourceSize: { width: number; height: number };
  size: { width: number; height: number };
  /** The original was turned as its EXIF data asked; the coordinates are those of the turned image. */
  rotated: boolean;
}

const MAX_MEGAPIXELS = 100;
const JPEG_QUALITY = 90;

/** What a file is, by its first bytes and not by its name. */
export function detectFormat(bytes: Uint8Array): ImageFormat | string | undefined {
  const ascii = (from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG') return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'WebP';
  if (ascii(0, 4) === 'GIF8') return 'GIF';
  if (ascii(4, 8) === 'ftyp') return /^(?:heic|heix|hevc|mif1|msf1)$/.test(ascii(8, 12)) ? 'HEIC' : ascii(8, 12) === 'avif' ? 'AVIF' : undefined;
  if (ascii(0, 2) === 'BM') return 'BMP';
  if (ascii(0, 4) === 'II*\0' || ascii(0, 4) === 'MM\0*') return 'TIFF';
  return undefined;
}

export function redact(bytes: Uint8Array, file: string, options: RedactOptions): RedactResult {
  const format = detectFormat(bytes);
  if (format !== 'png' && format !== 'jpeg') {
    throw new WorkflowError('image-invalid', format ? message('image.format', { file, format }) : message('image.unknown', { file }));
  }
  let image = decode(bytes, format, file);
  const rotation = format === 'jpeg' ? exifOrientation(bytes) : 1;
  image = orient(image, rotation);
  const sourceSize = { width: image.width, height: image.height };

  const [red, green, blue] = options.color ?? [0, 0, 0];
  for (const box of options.boxes ?? []) fill(image, inside(box, image, 'image.box-outside'), [red, green, blue]);
  if (options.crop) image = cut(image, inside(options.crop, image, 'image.crop-outside'));
  if (options.maxWidth && image.width > options.maxWidth) image = shrink(image, options.maxWidth);

  return { bytes: encode(image, options.format), sourceSize, size: { width: image.width, height: image.height }, rotated: rotation !== 1 };
}

function decode(bytes: Uint8Array, format: ImageFormat, file: string): Pixels {
  const size = format === 'png' ? pngSize(bytes) : undefined;
  if (size && size.width * size.height > MAX_MEGAPIXELS * 1e6) {
    throw new WorkflowError('image-invalid', message('image.too-large', { file, megapixels: Math.round((size.width * size.height) / 1e6), limit: MAX_MEGAPIXELS }));
  }
  try {
    if (format === 'png') {
      // Every kind of PNG (palette, grey, 16 bits, interlaced) comes out as 8-bit RGBA.
      const png = pngjs.PNG.sync.read(Buffer.from(bytes));
      return { width: png.width, height: png.height, data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.length) };
    }
    const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: MAX_MEGAPIXELS, maxMemoryUsageInMB: 2048 });
    return { width: decoded.width, height: decoded.height, data: decoded.data };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (/maxResolutionInMP|resolution/i.test(reason)) {
      throw new WorkflowError('image-invalid', message('image.too-large', { file, megapixels: `> ${MAX_MEGAPIXELS}`, limit: MAX_MEGAPIXELS }));
    }
    throw new WorkflowError('image-invalid', message('image.damaged', { file, reason }));
  }
}

function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 24) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** The orientation tag of the EXIF data of a JPEG file; 1 when there is none. */
export function exifOrientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) break; // the image data begins
    const length = view.getUint16(offset + 2);
    const exif = offset + 4;
    if (marker === 0xe1 && String.fromCharCode(...bytes.subarray(exif, exif + 6)) === 'Exif\0\0') {
      const tiff = exif + 6;
      if (tiff + 8 > bytes.length) return 1;
      const little = bytes[tiff] === 0x49;
      const ifd = tiff + view.getUint32(tiff + 4, little);
      if (ifd + 2 > bytes.length) return 1;
      const entries = view.getUint16(ifd, little);
      for (let index = 0; index < entries; index++) {
        const entry = ifd + 2 + index * 12;
        if (entry + 12 > bytes.length) return 1;
        if (view.getUint16(entry, little) === 0x0112) {
          const value = view.getUint16(entry + 8, little);
          return value >= 1 && value <= 8 ? value : 1;
        }
      }
      return 1;
    }
    offset += 2 + length;
  }
  return 1;
}

/** Turns the pixels the way a viewer shows them. */
function orient(image: Pixels, orientation: number): Pixels {
  if (orientation === 1) return image;
  const { width: w, height: h } = image;
  const swap = orientation >= 5;
  const width = swap ? h : w;
  const height = swap ? w : h;
  const source: Record<number, (x: number, y: number) => [number, number]> = {
    2: (x, y) => [w - 1 - x, y],
    3: (x, y) => [w - 1 - x, h - 1 - y],
    4: (x, y) => [x, h - 1 - y],
    5: (x, y) => [y, x],
    6: (x, y) => [y, h - 1 - x],
    7: (x, y) => [w - 1 - y, h - 1 - x],
    8: (x, y) => [w - 1 - y, x],
  };
  const from = source[orientation];
  if (!from) return image;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [sx, sy] = from(x, y);
      data.set(image.data.subarray((sy * w + sx) * 4, (sy * w + sx) * 4 + 4), (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

/** The part of a box inside the image; a box wholly outside is a mistake in the coordinates. */
function inside(box: Box, image: Pixels, error: 'image.box-outside' | 'image.crop-outside'): Box {
  const x = Math.max(0, box.x);
  const y = Math.max(0, box.y);
  const right = Math.min(image.width, box.x + box.width);
  const bottom = Math.min(image.height, box.y + box.height);
  if (right <= x || bottom <= y) {
    const area = `x ${box.x}, y ${box.y}, ${box.width} × ${box.height}`;
    throw new WorkflowError('image-invalid', message(error, { box: area, width: image.width, height: image.height }));
  }
  return { x, y, width: right - x, height: bottom - y };
}

function fill(image: Pixels, box: Box, [red, green, blue]: readonly number[]): void {
  for (let y = box.y; y < box.y + box.height; y++) {
    for (let x = box.x; x < box.x + box.width; x++) {
      image.data.set([red ?? 0, green ?? 0, blue ?? 0, 255], (y * image.width + x) * 4);
    }
  }
}

function cut(image: Pixels, box: Box): Pixels {
  const data = new Uint8Array(box.width * box.height * 4);
  for (let y = 0; y < box.height; y++) {
    const start = ((box.y + y) * image.width + box.x) * 4;
    data.set(image.data.subarray(start, start + box.width * 4), y * box.width * 4);
  }
  return { width: box.width, height: box.height, data };
}

/** Averages the pixels each new pixel covers, which keeps small text readable; colour is weighted by opacity. */
function shrink(image: Pixels, maxWidth: number): Pixels {
  const width = maxWidth;
  const height = Math.max(1, Math.round((image.height * maxWidth) / image.width));
  const across = weights(image.width, width);
  const down = weights(image.height, height);
  // First along the rows, then along the columns; values premultiplied by alpha, as floats.
  const rows = new Float64Array(width * image.height * 4);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < width; x++) {
      const sum = [0, 0, 0, 0];
      for (const [sx, weight] of across[x] ?? []) {
        const at = (y * image.width + sx) * 4;
        const alpha = (image.data[at + 3] ?? 0) / 255;
        for (let c = 0; c < 3; c++) sum[c] = (sum[c] ?? 0) + (image.data[at + c] ?? 0) * alpha * weight;
        sum[3] = (sum[3] ?? 0) + alpha * weight;
      }
      rows.set(sum, (y * width + x) * 4);
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sum = [0, 0, 0, 0];
      for (const [sy, weight] of down[y] ?? []) {
        for (let c = 0; c < 4; c++) sum[c] = (sum[c] ?? 0) + (rows[(sy * width + x) * 4 + c] ?? 0) * weight;
      }
      const alpha = sum[3] ?? 0;
      const at = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) data[at + c] = alpha > 0 ? Math.round((sum[c] ?? 0) / alpha) : 0;
      data[at + 3] = Math.round(alpha * 255);
    }
  }
  return { width, height, data };
}

/** For every new pixel, the old ones it covers and how much of each, summing to 1. */
function weights(from: number, to: number): [number, number][][] {
  const scale = from / to;
  const result: [number, number][][] = [];
  for (let index = 0; index < to; index++) {
    const start = index * scale;
    const end = start + scale;
    const parts: [number, number][] = [];
    for (let old = Math.floor(start); old < Math.min(from, Math.ceil(end)); old++) {
      const cover = Math.min(end, old + 1) - Math.max(start, old);
      if (cover > 0) parts.push([old, cover / scale]);
    }
    result.push(parts);
  }
  return result;
}

function encode(image: Pixels, format: ImageFormat): Uint8Array {
  const { width, height } = image;
  const data = Buffer.from(image.data);
  let opaque = true;
  for (let at = 0; at < data.length; at += 4) {
    const alpha = data[at + 3] ?? 255;
    if (alpha === 255) continue;
    opaque = false;
    if (format === 'jpeg') {
      // JPEG has no transparency: put the pixel on white, so that nothing hidden behind it shows up.
      for (let c = 0; c < 3; c++) data[at + c] = Math.round(((data[at + c] ?? 0) * alpha + 255 * (255 - alpha)) / 255);
      data[at + 3] = 255;
    } else if (alpha === 0) {
      data.fill(0, at, at + 3); // colour of an invisible pixel could carry what was covered before
    }
  }
  if (format === 'jpeg') return new Uint8Array(jpeg.encode({ width, height, data }, JPEG_QUALITY).data);
  const png = new pngjs.PNG({ width, height });
  png.data = data;
  return new Uint8Array(pngjs.PNG.sync.write(png, { colorType: opaque ? 2 : 6 }));
}
