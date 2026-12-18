/**
 * Detects an animated WebP (an ANIM chunk in a RIFF/WEBP container) from the start of the file.
 *
 * WordPress keeps only the first frame in the scaled-down copies it makes, so an animated image has
 * to be inserted without `srcset`; see `MediaItem.animated`.
 */
export function isAnimatedWebp(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, 64)).toString('latin1');
  return head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP' && head.includes('ANIM');
}
