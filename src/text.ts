/*
 * Character classes of the reference converter, which runs on .NET regular expressions.
 * JavaScript differs: its \w and \d are ASCII only, and its \s includes U+FEFF but not U+0085.
 * .NET matches UTF-16 code units, so characters outside the BMP are never letters or digits.
 */
const ASTRAL = '[\\u{10000}-\\u{10FFFF}]';
const SPACE = '[[\\s\\x85]--\\uFEFF]';
const CLASSES: Record<string, string> = {
  w: `[[\\p{L}\\p{Mn}\\p{Nd}\\p{Pc}]--${ASTRAL}]`,
  d: `[\\p{Nd}--${ASTRAL}]`,
  s: SPACE,
  S: `[^${SPACE}]`,
};

/** Builds a RegExp in which \w, \d, \s and \S have the meaning above and `.` matches any character. */
export function re(source: string, flags = ''): RegExp {
  return new RegExp(
    source.replace(/\\(.)/gs, (escape, char: string) => CLASSES[char] ?? escape),
    `sv${flags}`,
  );
}

const LEADING = re('^\\s+');
const TRAILING = re('\\s+$');

export const trimStart = (text: string): string => text.replace(LEADING, '');
export const trimEnd = (text: string): string => text.replace(TRAILING, '');
export const trim = (text: string): string => trimEnd(trimStart(text));
