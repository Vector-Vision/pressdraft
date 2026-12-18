/*
 * The integration tests run against a real WordPress on this computer, and only when these variables are set:
 *   PRESSDRAFT_TEST_URL, PRESSDRAFT_TEST_USER, PRESSDRAFT_TEST_PASSWORD (an application password)
 * They delete everything they create. Any address but this computer is refused.
 */
import assert from 'node:assert/strict';
import { credentialsFromEnv, WpClient } from '../../src/index.js';

export const url = process.env['PRESSDRAFT_TEST_URL'] ?? '';
export const skip = url ? false : 'PRESSDRAFT_TEST_URL is not set';

/** The smallest PNG, one pixel. */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

export function localClient(): WpClient {
  if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname)) {
    throw new Error('PRESSDRAFT_TEST_URL must point to this computer.');
  }
  return new WpClient({ url, credentials: credentialsFromEnv('test'), timeoutMs: 120_000 });
}

/** Remembers what a test created, so that it can be deleted even after a failure. */
export class Created {
  readonly deleted: string[] = [];
  private readonly items = new Map<string, string>();

  constructor(private readonly client: WpClient) {}

  add(collection: 'posts' | 'media', id: number): void {
    this.items.set(`${collection} ${id}`, `/wp/v2/${collection}/${id}`);
  }

  async deleteAll(): Promise<void> {
    for (const [name, route] of [...this.items]) {
      const { data } = await this.client.delete<{ deleted: boolean }>(route, { force: true });
      assert.equal(data.deleted, true);
      await assert.rejects(this.client.get(route), { code: 'not-found' });
      this.items.delete(name);
      this.deleted.push(name);
    }
  }
}
