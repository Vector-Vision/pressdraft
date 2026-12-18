import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import type { Schema } from './schema.js';

/** Names of settings and the form of WordPress application passwords. */
const PASSWORD_NAME = /pass|pwd|secret|token|credential|heslo/i;
const PASSWORD_VALUE = /^(?=.*\d)(?:[A-Za-z0-9]{4} ){5}[A-Za-z0-9]{4}$/;

/** Checks a value against the schema. Problems name the setting, never its value: it could be a password. */
export function validate(value: unknown, schema: Schema, path = ''): Message[] {
  const at = path || '/';
  if (typeof value === 'string' && PASSWORD_VALUE.test(value)) return [message('profile.password', { path: at })];
  if (!hasType(value, schema.type)) return [message('profile.type', { path: at, expected: schema.type })];

  if (typeof value === 'string') {
    if (schema.enum && !schema.enum.includes(value)) return [message('profile.value', { path: at, expected: schema.enum })];
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return [message('profile.form', { path: at })];
  }
  if (typeof value === 'number' && schema.minimum !== undefined && value < schema.minimum) {
    return [message('profile.too-small', { path: at, minimum: schema.minimum })];
  }
  if (Array.isArray(value)) {
    const { items } = schema;
    return items ? value.flatMap((item, index) => validate(item, items, `${path}[${index}]`)) : [];
  }
  return isObject(value) ? validateObject(value, schema, path) : [];
}

function validateObject(object: Record<string, unknown>, schema: Schema, path: string): Message[] {
  const child = (name: string): string => (path ? `${path}.${name}` : name);
  const problems: Message[] = [];
  for (const name of schema.required ?? []) {
    if (!Object.hasOwn(object, name)) problems.push(message('profile.required', { path: child(name) }));
  }
  if (Object.keys(object).length < (schema.minProperties ?? 0)) problems.push(message('profile.form', { path: path || '/' }));
  const patterns = Object.entries(schema.patternProperties ?? {});
  for (const [name, value] of Object.entries(object)) {
    const properties = schema.properties ?? {};
    const inner =
      (Object.hasOwn(properties, name) ? properties[name] : undefined) ??
      patterns.find(([pattern]) => new RegExp(pattern).test(name))?.[1] ??
      schema.additionalProperties;
    if (inner) problems.push(...validate(value, inner, child(name)));
    else problems.push(message(PASSWORD_NAME.test(name) ? 'profile.password' : 'profile.unknown', { path: child(name) }));
  }
  return problems;
}

function hasType(value: unknown, type: Schema['type']): boolean {
  if (type === 'object') return isObject(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'integer') return Number.isSafeInteger(value);
  return typeof value === type;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
