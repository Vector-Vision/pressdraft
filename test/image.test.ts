import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { describe, it } from 'node:test';
import jpeg from 'jpeg-js';
import pngjs from 'pngjs';
import { detectFormat, exifOrientation, redact } from '../src/mcp/image.js';

/** An image of the given size, its pixels given by a function. */
function pixels(width: number, height: number, color: (x: number, y: number) => number[]): Buffer {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(color(x, y), (y * width + x) * 4);
  return data;
}

function png(width: number, height: number, color: (x: number, y: number) => number[]): Buffer {
  const image = new pngjs.PNG({ width, height });
  image.data = pixels(width, height, color);
  return pngjs.PNG.sync.write(image);
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A PNG with private data in text chunks, before the image data and after it. */
function pngWithText(width: number, height: number, color: (x: number, y: number) => number[]): Buffer {
  const plain = png(width, height, color);
  const ihdrEnd = 8 + 25;
  const iend = plain.length - 12;
  return Buffer.concat([
    plain.subarray(0, ihdrEnd),
    chunk('tEXt', Buffer.from('Author\0secret-person', 'latin1')),
    chunk('zTXt', Buffer.concat([Buffer.from('Comment\0\0', 'latin1'), deflateSync('secret-host')])),
    plain.subarray(ihdrEnd, iend),
    chunk('tEXt', Buffer.from('Location\0secret-place', 'latin1')),
    plain.subarray(iend),
  ]);
}

/** A JPEG with EXIF (orientation and an artist) and a comment. */
function jpegWithExif(width: number, height: number, color: (x: number, y: number) => number[], orientation: number): Buffer {
  const plain = Buffer.from(jpeg.encode({ width, height, data: pixels(width, height, color) }, 95).data);
  const tiff = Buffer.alloc(8 + 2 + 2 * 12 + 4 + 16);
  tiff.write('II*\0', 0, 'latin1');
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(2, 8);
  tiff.writeUInt16LE(0x0112, 10); // orientation, SHORT, 1
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(orientation, 18);
  tiff.writeUInt16LE(0x013b, 22); // artist, ASCII
  tiff.writeUInt16LE(2, 24);
  tiff.writeUInt32LE(14, 26);
  tiff.writeUInt32LE(8 + 2 + 24 + 4, 30);
  tiff.write('secret-person\0', 8 + 2 + 24 + 4, 'latin1');
  const app1 = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const segment = (marker: number, data: Buffer): Buffer => {
    const head = Buffer.from([0xff, marker, 0, 0]);
    head.writeUInt16BE(data.length + 2, 2);
    return Buffer.concat([head, data]);
  };
  return Buffer.concat([plain.subarray(0, 2), segment(0xe1, app1), segment(0xfe, Buffer.from('secret-comment')), plain.subarray(2)]);
}

const pngChunks = (bytes: Uint8Array): string[] => {
  const types: string[] = [];
  const buffer = Buffer.from(bytes);
  for (let at = 8; at < buffer.length; at += 12 + buffer.readUInt32BE(at)) types.push(buffer.toString('latin1', at + 4, at + 8));
  return types;
};

const jpegMarkers = (bytes: Uint8Array): number[] => {
  const buffer = Buffer.from(bytes);
  const markers: number[] = [];
  for (let at = 2; at < buffer.length && buffer[at] === 0xff; at += 2 + buffer.readUInt16BE(at + 2)) {
    markers.push(buffer[at + 1] ?? 0);
    if (buffer[at + 1] === 0xda) break;
  }
  return markers;
};

const readPng = (bytes: Uint8Array): pngjs.PNG => pngjs.PNG.sync.read(Buffer.from(bytes));
const at = (image: { width: number; data: Uint8Array }, x: number, y: number): number[] => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];
const near = (actual: number[], expected: number[], tolerance = 40): boolean => expected.every((value, index) => Math.abs((actual[index] ?? 0) - value) <= tolerance);

const GREY = (): number[] => [200, 200, 200, 255];

describe('the anonymization of images', () => {
  it('covers areas of a PNG and leaves the rest as it was', () => {
    const result = redact(png(40, 30, (x, y) => [x * 5, y * 5, 100, 255]), 'a.png', {
      boxes: [{ x: 5, y: 5, width: 10, height: 4 }],
      color: [255, 0, 255],
      format: 'png',
    });
    const image = readPng(result.bytes);
    assert.deepEqual([image.width, image.height, result.sourceSize, result.rotated], [40, 30, { width: 40, height: 30 }, false]);
    for (const [x, y] of [[5, 5], [14, 8], [10, 6]] as const) assert.deepEqual(at(image, x, y), [255, 0, 255, 255]);
    for (const [x, y] of [[4, 5], [15, 8], [10, 9], [0, 0]] as const) assert.deepEqual(at(image, x, y), [x * 5, y * 5, 100, 255]);
  });

  it('writes no metadata: no text chunks in a PNG, no EXIF or comment in a JPEG', () => {
    const fromPng = redact(pngWithText(20, 10, GREY), 'a.png', { format: 'png' });
    assert.deepEqual(pngChunks(fromPng.bytes), ['IHDR', 'IDAT', 'IEND']);
    assert.doesNotMatch(Buffer.from(fromPng.bytes).toString('latin1'), /secret/);

    const original = jpegWithExif(16, 8, GREY, 1);
    assert.match(original.toString('latin1'), /secret-person[^]*secret-comment/);
    for (const format of ['jpeg', 'png'] as const) {
      const result = redact(original, 'a.jpg', { format });
      const text = Buffer.from(result.bytes).toString('latin1');
      assert.doesNotMatch(text, /secret|Exif/, format);
      if (format === 'jpeg') assert.deepEqual(jpegMarkers(result.bytes).filter((marker) => marker === 0xe1 || marker === 0xfe), []);
    }
  });

  it('turns a JPEG as its EXIF data says, before the areas are covered', () => {
    // Left half red, right half blue; orientation 6 = turn clockwise: red comes to the top.
    const original = jpegWithExif(16, 8, (x) => (x < 8 ? [255, 0, 0, 255] : [0, 0, 255, 255]), 6);
    assert.equal(exifOrientation(original), 6);
    const result = redact(original, 'a.jpg', { boxes: [{ x: 0, y: 14, width: 8, height: 2 }], color: [0, 255, 0], format: 'png' });
    const image = readPng(result.bytes);
    assert.deepEqual([image.width, image.height, result.rotated], [8, 16, true]);
    assert.ok(near(at(image, 4, 2), [255, 0, 0]), String(at(image, 4, 2)));
    assert.ok(near(at(image, 4, 11), [0, 0, 255]), String(at(image, 4, 11)));
    assert.deepEqual(at(image, 4, 15), [0, 255, 0, 255]);
    for (const orientation of [2, 3, 4, 5, 7, 8]) {
      const turned = redact(jpegWithExif(16, 8, GREY, orientation), 'a.jpg', { format: 'png' }).size;
      assert.deepEqual(turned, orientation >= 5 ? { width: 8, height: 16 } : { width: 16, height: 8 }, String(orientation));
    }
  });

  it('crops after covering and shrinks by averaging', () => {
    const cropped = redact(png(40, 30, GREY), 'a.png', {
      boxes: [{ x: 0, y: 0, width: 20, height: 30 }],
      crop: { x: 10, y: 10, width: 20, height: 10 },
      format: 'png',
    });
    const image = readPng(cropped.bytes);
    assert.deepEqual([image.width, image.height, cropped.sourceSize.width], [20, 10, 40]);
    assert.deepEqual([at(image, 9, 0), at(image, 10, 0)], [[0, 0, 0, 255], [200, 200, 200, 255]]);

    // Black and white stripes, one pixel each, become grey.
    const stripes = redact(png(100, 50, (x) => (x % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255])), 'a.png', { maxWidth: 50, format: 'png' });
    const small = readPng(stripes.bytes);
    assert.deepEqual([small.width, small.height], [50, 25]);
    assert.ok(near(at(small, 20, 10), [128, 128, 128, 255], 2), String(at(small, 20, 10)));
    assert.deepEqual(redact(png(40, 30, GREY), 'a.png', { maxWidth: 100, format: 'png' }).size, { width: 40, height: 30 });
  });

  it('hides nothing in transparent pixels', () => {
    const original = png(4, 1, (x) => [9, 99, 199, x === 0 ? 0 : x === 1 ? 128 : 255]);
    const asPng = readPng(redact(original, 'a.png', { format: 'png' }).bytes);
    assert.deepEqual(at(asPng, 0, 0), [0, 0, 0, 0]);
    assert.deepEqual(at(asPng, 3, 0), [9, 99, 199, 255]);
    const asJpeg = jpeg.decode(redact(original, 'a.png', { format: 'jpeg' }).bytes, { useTArray: true });
    assert.ok(near(at(asJpeg, 0, 0), [255, 255, 255]), String(at(asJpeg, 0, 0)));
  });

  it('refuses other formats and areas outside the image', () => {
    const webp = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'), Buffer.alloc(20)]);
    assert.equal(detectFormat(webp), 'WebP');
    assert.throws(() => redact(webp, 'a.webp', { format: 'png' }), { code: 'image-invalid', message: /WebP image\. The tool reads PNG and JPEG only/ });
    assert.throws(() => redact(Buffer.from('GIF89a......'), 'a.gif', { format: 'png' }), { message: /GIF/ });
    assert.throws(() => redact(Buffer.from('hello'), 'a.png', { format: 'png' }), { message: /not a PNG or JPEG/ });
    assert.throws(() => redact(png(10, 10, GREY).subarray(0, 60), 'a.png', { format: 'png' }), { message: /cannot be read/ });
    assert.throws(() => redact(png(10, 10, GREY), 'a.png', { boxes: [{ x: 10, y: 0, width: 5, height: 5 }], format: 'png' }), {
      message: /outside the image of 10 × 10 pixels/,
    });
    // Partly outside: the part inside is covered.
    const partly = readPng(redact(png(10, 10, GREY), 'a.png', { boxes: [{ x: 8, y: 8, width: 50, height: 50 }], format: 'png' }).bytes);
    assert.deepEqual(at(partly, 9, 9), [0, 0, 0, 255]);
  });
});
