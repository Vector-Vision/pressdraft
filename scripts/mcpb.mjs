#!/usr/bin/env node
/*
 * Builds the package for Claude Desktop and NEXI Studio, dist-mcpb/pressdraft-<version>.mcpb, from the bundle of the
 * plugin and mcpb/manifest.json. The same sources give the same bytes: fixed order and time, text with LF.
 * It checks the manifest first: the version of package.json, no field that asks for a secret (NEXI Studio refuses
 * such a package; the password comes by an approval in WordPress), and that the files it names exist.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const manifest = JSON.parse(readFileSync('mcpb/manifest.json', 'utf8'));

/** Files of the package: where they are served from in the package, and where they come from. */
const FILES = [
  ['manifest.json', 'mcpb/manifest.json'],
  ['server/pressdraft-mcp.mjs', 'plugin/server/pressdraft-mcp.mjs'],
  ['server/THIRD-PARTY-LICENSES.txt', 'plugin/server/THIRD-PARTY-LICENSES.txt'],
  ['LICENSE', 'LICENSE'],
];

const problems = [];
if (manifest.version !== version) problems.push(`mcpb/manifest.json has the version ${manifest.version}, package.json ${version}.`);
if (manifest.manifest_version !== '0.3') problems.push('manifest_version must be 0.3.');
for (const field of ['name', 'version', 'description', 'author', 'server']) if (!manifest[field]) problems.push(`The manifest lacks ${field}.`);
for (const [key, field] of Object.entries(manifest.user_config ?? {})) {
  if (field.sensitive) problems.push(`user_config.${key} is sensitive: NEXI Studio refuses such a package.`);
}
const entry = manifest.server?.entry_point;
if (!FILES.some(([name]) => name === entry)) problems.push(`server.entry_point ${entry} is not a file of the package.`);
for (const [, source] of FILES) if (!existsSync(source)) problems.push(`${source} is missing; run "npm run bundle".`);
if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}

// 1980-01-01 00:00, the earliest time a zip file knows: the same for every build.
const TIME = 0;
const DATE = (1 << 5) | 1;

function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const nameBytes = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // names in UTF-8
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(TIME, 10);
    local.writeUInt16LE(DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBytes, packed);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4); // made by
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x0800, 8);
    record.writeUInt16LE(8, 10);
    record.writeUInt16LE(TIME, 12);
    record.writeUInt16LE(DATE, 14);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(packed.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(nameBytes.length, 28);
    record.writeUInt32LE(offset, 42);
    central.push(record, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const files = FILES.map(([name, source]) => [name, Buffer.from(readFileSync(source, 'utf8').replaceAll('\r\n', '\n'), 'utf8')]);
const bytes = zip(files);
const output = `dist-mcpb/pressdraft-${version}.mcpb`;
mkdirSync('dist-mcpb', { recursive: true });
writeFileSync(output, bytes);
const sha256 = createHash('sha256').update(bytes).digest('hex');
console.log(`Written: ${output} (${Math.round(bytes.length / 1024)} kB, sha256 ${sha256})`);
