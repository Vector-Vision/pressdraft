/*
 * Runs the approval helper as its own process for the tests, with a store of approval items in a file of the test
 * instead of the password store of the system. Only the tests use it.
 */
import { readFile, rm, writeFile } from 'node:fs/promises';
import { runHelper } from '../../src/mcp/helper.js';

const file = process.env['PRESSDRAFT_TEST_ITEMS'] ?? '';
await runHelper({
  read: () => readFile(file, 'utf8').catch(() => undefined),
  write: (_site, text) => writeFile(file, text),
  delete: async () => {
    await rm(file, { force: true });
    return true;
  },
});
