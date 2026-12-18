/*
 * Runs against a real, local WordPress, and only when these variables are set:
 *   PRESSDRAFT_TEST_URL, PRESSDRAFT_TEST_USER, PRESSDRAFT_TEST_PASSWORD (an application password)
 * It creates one draft and one image and deletes both. Any address but this computer is refused.
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import {
  convert,
  Credentials,
  credentialsFromEnv,
  listAuthors,
  listCategories,
  listTags,
  uploadMedia,
  whoami,
  WpClient,
  WpError,
} from '../../src/index.js';

const url = process.env['PRESSDRAFT_TEST_URL'];
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe('local WordPress', { skip: url ? false : 'PRESSDRAFT_TEST_URL is not set' }, () => {
  if (!url) return;
  if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname)) {
    throw new Error('PRESSDRAFT_TEST_URL must point to this computer.');
  }
  const client = new WpClient({ url, credentials: credentialsFromEnv('test') });
  const created: { route: string; id: number }[] = [];

  async function remove(item: { route: string; id: number }): Promise<void> {
    const { data } = await client.delete<{ deleted: boolean }>(`${item.route}/${item.id}`, { force: true });
    assert.equal(data.deleted, true);
    created.splice(created.indexOf(item), 1);
  }
  // Only what a failed test left behind.
  after(async () => {
    for (const item of [...created]) await remove(item);
  });

  it('whoami', async (t) => {
    const connection = await whoami(client);
    assert.ok(connection.can.createPosts && connection.can.uploadMedia);
    t.diagnostic(JSON.stringify(connection));
  });

  it('a wrong password is refused with a hint', async (t) => {
    const user = credentialsFromEnv('test').user;
    const wrong = new WpClient({ url, credentials: new Credentials(user, 'wrong wrong wrong') });
    await assert.rejects(whoami(wrong), (error) => {
      assert.ok(error instanceof WpError);
      assert.equal(error.code, 'unauthorized');
      t.diagnostic(error.message);
      return true;
    });
  });

  it('a missing post and a missing route', async () => {
    await assert.rejects(client.get('/wp/v2/posts/999999999'), { code: 'not-found', wpCode: 'rest_post_invalid_id' });
    await assert.rejects(client.get('/wp/v2/no-such-route'), { code: 'not-found', wpCode: 'rest_no_route' });
  });

  it('categories, tags and authors', async (t) => {
    const [categories, tags, authors] = await Promise.all([listCategories(client), listTags(client), listAuthors(client)]);
    const { total } = await client.get('/wp/v2/tags', { per_page: 1 });
    assert.equal(tags.length, total);
    assert.equal(new Set(tags.map((tag) => tag.id)).size, tags.length);
    assert.ok(categories.length > 0);
    const { user } = await whoami(client);
    assert.ok(authors.some((author) => author.id === user.id));
    t.diagnostic(`categories ${categories.length}, tags ${tags.length}, authors ${authors.length}`);
  });

  it('uploads an image, creates a draft with it and deletes both', async (t) => {
    const media = await uploadMedia(client, { filename: 'pressdraft-test.png', data: PNG, alt: 'Test', caption: 'Test' });
    const image = { route: '/wp/v2/media', id: media.id };
    created.push(image);
    assert.ok(media.url.startsWith(url));

    const content = convert('## Test\n\nPříliš **žluťoučký** kůň.\n\n![Test](a.png)', { 'a.png': media });
    const { data } = await client.post<{ id: number; status: string; content: { raw: string } }>(
      '/wp/v2/posts',
      { title: 'pressdraft integration test', status: 'draft', content },
      { context: 'edit' },
    );
    const post = { route: '/wp/v2/posts', id: data.id };
    created.push(post);
    assert.equal(data.status, 'draft');
    assert.ok(data.content.raw.includes(`wp-image-${media.id}`));
    assert.ok(data.content.raw.includes('Příliš <strong>žluťoučký</strong> kůň.'));

    await remove(post);
    await remove(image);
    for (const { route, id } of [post, image]) {
      await assert.rejects(client.get(`${route}/${id}`), { code: 'not-found' });
    }
    t.diagnostic(`created and deleted: post ${post.id}, media ${image.id}`);
  });
});
