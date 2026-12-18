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
import { Created, localClient, PNG, skip, url } from './local.js';

describe('local WordPress', { skip }, () => {
  if (skip) return;
  const client = localClient();
  const created = new Created(client);
  after(() => created.deleteAll());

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
    created.add('media', media.id);
    assert.ok(media.url.startsWith(url));

    const content = convert('## Test\n\nPříliš **žluťoučký** kůň.\n\n![Test](a.png)', { 'a.png': media });
    const { data } = await client.post<{ id: number; status: string; content: { raw: string } }>(
      '/wp/v2/posts',
      { title: 'pressdraft integration test', status: 'draft', content },
      { context: 'edit' },
    );
    created.add('posts', data.id);
    assert.equal(data.status, 'draft');
    assert.ok(data.content.raw.includes(`wp-image-${media.id}`));
    assert.ok(data.content.raw.includes('Příliš <strong>žluťoučký</strong> kůň.'));

    await created.deleteAll();
    t.diagnostic(`created and deleted: ${created.deleted.join(', ')}`);
  });
});
