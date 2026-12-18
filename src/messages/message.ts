import { cs } from './cs.js';
import { en } from './en.js';

export const LANGUAGES = ['en', 'cs'] as const;
export type Language = (typeof LANGUAGES)[number];
export type MessageKey = keyof typeof en;

/** A list is written with commas; `lines` puts every entry on a line of its own. */
export type MessageValue = string | number | Message | readonly (string | Message)[] | { lines: readonly (string | Message)[] };

type Placeholder<T extends string> = T extends `${string}{${infer Name}}${infer Rest}` ? Name | Placeholder<Rest> : never;
type Values<K extends MessageKey> = [Placeholder<(typeof en)[K]>] extends [never]
  ? []
  : [values: { [Name in Placeholder<(typeof en)[K]>]: MessageValue }];

const CATALOGS: Readonly<Record<Language, Readonly<Record<MessageKey, string>>>> = { en, cs };

/** A text for people that can be written in any supported language. As a string it is in English. */
export class Message {
  constructor(
    readonly key: MessageKey,
    readonly values: Readonly<Record<string, MessageValue>> = {},
  ) {}

  in(language: Language): string {
    return CATALOGS[language][this.key].replace(/\{(\w+)\}/g, (whole, name: string) => {
      const value = this.values[name];
      return value === undefined ? whole : write(value, language);
    });
  }

  toString(): string {
    return this.in('en');
  }

  toJSON(): string {
    return this.in('en');
  }
}

function write(value: MessageValue, language: Language): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (value instanceof Message) return value.in(language);
  if ('lines' in value) return value.lines.map((line) => `- ${write(line, language)}`).join('\n');
  return value.map((item) => write(item, language)).join(', ');
}

/** The compiler checks that the values match the placeholders of the text. */
export function message<K extends MessageKey>(key: K, ...[values]: Values<K>): Message {
  return new Message(key, values);
}

/** Base of all errors of the package. `message` is in English; `localize` gives the other languages. */
export class LocalizedError extends Error {
  constructor(readonly text: Message) {
    super(text.in('en'));
  }
}

/** The text of a message or an error in the given language. Errors from elsewhere stay as they are. */
export function localize(value: unknown, language: Language): string {
  if (value instanceof Message) return value.in(language);
  if (value instanceof LocalizedError) return value.text.in(language);
  return value instanceof Error ? value.message : String(value);
}
