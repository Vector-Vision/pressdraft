import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inspect } from 'node:util';
import {
  Credentials,
  credentialsFromEnv,
  listAuthors,
  listCategories,
  listTags,
  uploadMedia,
  whoami,
  WpClient,
  WpError,
} from '../src/index.js';
import type { WpClientOptions, WpErrorCode } from '../src/index.js';

const SITE = 'https://blog.example.invalid';
const PASSWORD = 'abcd EFGH 1234 ijkl';
const BASIC = Buffer.from(`writer:${PASSWORD}`).toString('base64');
const credentials = new Credentials('writer', PASSWORD);

interface Call {
  method: string;
  url: URL;
  route: string | null;
  headers: Headers;
  body: unknown;
}
type Handler = (call: Call) => Response | Promise<Response>;

const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const html = (status = 200): Response => new Response('<!DOCTYPE html><title>Home</title>', { status });
const wpError = (status: number, code: string, message = 'Message'): Response =>
  json({ code, message, data: { status } }, status);
const INDEX = { namespaces: ['oembed/1.0', 'wp/v2'] };

/** A site whose REST API answers at `?rest_route=`; `/wp-json/` shows the home page, as with plain permalinks. */
function site(handler: Handler, options: Partial<WpClientOptions> = {}): { client: WpClient; calls: Call[] } {
  const calls: Call[] = [];
  const mock = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    assert.equal(init.redirect, 'manual');
    const url = new URL(String(input));
    const call: Call = {
      method: init.method ?? 'GET',
      url,
      route: url.searchParams.get('rest_route'),
      headers: new Headers(init.headers),
      body: init.body,
    };
    calls.push(call);
    if (call.route === '/') return json(INDEX);
    if (call.route === null) return html();
    return handler(call);
  };
  return { calls, client: new WpClient({ url: SITE, credentials, fetch: mock as typeof fetch, ...options }) };
}

/** A client whose every request gets the given answer. */
const answering = (answer: () => Response | Promise<Response>, options: Partial<WpClientOptions> = {}): WpClient =>
  new WpClient({ url: SITE, credentials, fetch: (async () => answer()) as typeof fetch, ...options });

const failsWith =
  (code: WpErrorCode, pattern = /./) =>
  (error: unknown): boolean => {
    assert.ok(error instanceof WpError, String(error));
    assert.equal(error.code, code, error.message);
    assert.match(error.message, pattern);
    assertNoSecret(inspect(error, { depth: 9, showHidden: true }));
    return true;
  };

function assertNoSecret(text: string): void {
  for (const secret of [PASSWORD, PASSWORD.replaceAll(' ', ''), BASIC]) assert.ok(!text.includes(secret), 'secret leaked');
}

describe('credentials', () => {
  it('come from the variables of the target', () => {
    const env = { PRESSDRAFT_MY_BLOG_USER: 'writer', PRESSDRAFT_MY_BLOG_PASSWORD: `${PASSWORD}\n` };
    assert.equal(credentialsFromEnv('my-blog', env).authorization(), `Basic ${BASIC}`);
  });

  it('name the missing variables', () => {
    assert.throws(() => credentialsFromEnv('test', {}), failsWith('credentials-missing', /PRESSDRAFT_TEST_USER and PRESSDRAFT_TEST_PASSWORD/));
    assert.throws(
      () => credentialsFromEnv('test', { PRESSDRAFT_TEST_USER: 'writer', PRESSDRAFT_TEST_PASSWORD: ' ' }),
      failsWith('credentials-missing', /only half filled in: .* have the account writer, but no application password .*PRESSDRAFT_TEST_PASSWORD\)/),
    );
    assert.throws(
      () => credentialsFromEnv('test', { PRESSDRAFT_TEST_PASSWORD: PASSWORD }),
      (thrown: Error) => {
        assertNoSecret(thrown.message);
        return failsWith('credentials-missing', /only half filled in: .* have an application password, but no account .*PRESSDRAFT_TEST_USER\)/)(thrown);
      },
    );
  });

  it('reject a target that is no variable name and a user with a colon', () => {
    assert.throws(() => credentialsFromEnv('a b', {}), failsWith('credentials-invalid'));
    assert.throws(() => new Credentials('a:b', 'x'), failsWith('credentials-invalid'));
  });

  it('do not show the password when printed', () => {
    const { client } = site(() => json({}));
    for (const value of [credentials, client]) {
      assertNoSecret(inspect(value, { depth: 9, showHidden: true }));
      assertNoSecret(JSON.stringify(value));
      assertNoSecret(String(value));
    }
  });
});

describe('site address', () => {
  it('is normalized and may contain a folder', async () => {
    const { client, calls } = site(() => json([]), { url: `${SITE}/news//` });
    await client.get('/wp/v2/posts');
    assert.equal(client.url, `${SITE}/news`);
    assert.equal(calls.at(-1)?.url.pathname, '/news/');
  });

  it('must be a plain http(s) address', () => {
    const withUser = new URL(SITE);
    withUser.username = 'writer';
    for (const url of ['blog', 'ftp://blog.example.invalid', `${SITE}/?p=1`, `${SITE}/#a`, withUser.href]) {
      assert.throws(() => new WpClient({ url }), failsWith('url-invalid'), url);
    }
  });

  it('must be encrypted when a password is sent, except on this computer', () => {
    const insecure = 'http://blog.example.invalid';
    assert.throws(() => new WpClient({ url: insecure, credentials }), failsWith('url-insecure'));
    assert.throws(() => new WpClient({ url: 'http://localhost.example.invalid', credentials }), failsWith('url-insecure'));
    assert.ok(new WpClient({ url: insecure }));
    for (const url of ['http://localhost:8080', 'http://127.0.0.1:8080']) assert.ok(new WpClient({ url, credentials }));
  });
});

describe('REST path', () => {
  it('is /wp-json/ when it answers', async () => {
    const urls: string[] = [];
    const client = new WpClient({
      url: SITE,
      fetch: (async (input: unknown) => {
        urls.push(String(input));
        return json(urls.length === 1 ? INDEX : []);
      }) as typeof fetch,
    });
    await client.get('/wp/v2/posts', { status: 'draft', include: [1, 2], search: undefined });
    assert.equal(await client.restPath(), '/wp-json/');
    assert.deepEqual(urls, [`${SITE}/wp-json/?_fields=namespaces`, `${SITE}/wp-json/wp/v2/posts?status=draft&include=1%2C2`]);
  });

  for (const [name, first] of [
    ['404', () => html(404)],
    ['the home page', () => html(200)],
    ['a redirect', () => new Response(null, { status: 301, headers: { Location: `${SITE}/wp-json/x/` } })],
    ['some other JSON', () => json({ ok: true })],
  ] as const) {
    it(`falls back to ?rest_route= when /wp-json/ gives ${name}`, async () => {
      const client = new WpClient({
        url: SITE,
        fetch: (async (input: unknown) => (String(input).includes('/wp-json/') ? first() : json(INDEX))) as typeof fetch,
      });
      assert.equal(await client.restPath(), '?rest_route=');
    });
  }

  it('is detected once, even for parallel requests, and without the password', async () => {
    const { client, calls } = site(() => json([]));
    await Promise.all([client.get('/wp/v2/posts'), client.get('/wp/v2/tags')]);
    await client.get('/wp/v2/posts');
    assert.equal(calls.length, 2 + 3);
    assert.deepEqual(calls.map((call) => call.headers.get('Authorization')), [null, null, ...Array(3).fill(`Basic ${BASIC}`)]);
  });

  it('is not detected when given', async () => {
    const { client, calls } = site(() => json([]), { restPath: '?rest_route=' });
    await client.get('/wp/v2/posts');
    assert.equal(calls.length, 1);
  });

  it('is accepted when the API is closed to anonymous visitors', async () => {
    assert.equal(await answering(() => wpError(401, 'rest_cannot_access')).restPath(), '/wp-json/');
  });

  it('fails clearly without WordPress, and the password is not sent', async () => {
    const sent: (string | null)[] = [];
    const client = new WpClient({
      url: SITE,
      credentials,
      fetch: (async (_input: unknown, init: RequestInit) => {
        sent.push(new Headers(init.headers).get('Authorization'));
        return html(501);
      }) as typeof fetch,
    });
    await assert.rejects(client.get('/wp/v2/posts'), failsWith('rest-not-found', /HTTP 501.*HTTP 501/));
    assert.deepEqual(sent, [null, null]);
  });

  it('reports where the site redirects, without the query', async () => {
    const redirect = (): Response =>
      new Response(null, { status: 301, headers: { Location: 'https://www.example.invalid/wp-json/?token=1' } });
    await assert.rejects(answering(redirect).get('/wp/v2/posts'), failsWith('redirect', /to https:\/\/www\.example\.invalid\/wp-json\/\. Use/));
  });

  it('is detected again after a failure', async () => {
    let down = true;
    const client = answering(() => {
      if (down) throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
      return json(INDEX);
    });
    await assert.rejects(client.restPath(), failsWith('network', /ECONNREFUSED/));
    down = false;
    assert.equal(await client.restPath(), '/wp-json/');
  });
});

describe('requests', () => {
  it('send JSON and return the answer', async () => {
    const { client, calls } = site(() => json({ id: 5, status: 'draft' }, 201));
    const response = await client.post('/wp/v2/posts', { title: 'Žluťoučký' }, { context: 'edit' });
    assert.deepEqual(response, { status: 201, data: { id: 5, status: 'draft' }, total: undefined, totalPages: undefined });
    const call = calls.at(-1);
    assert.equal(call?.method, 'POST');
    assert.equal(call?.route, '/wp/v2/posts');
    assert.equal(call?.url.searchParams.get('context'), 'edit');
    assert.equal(call?.headers.get('Content-Type'), 'application/json; charset=utf-8');
    assert.equal(call?.body, '{"title":"Žluťoučký"}');
  });

  it('delete with parameters and accept an empty answer', async () => {
    const { client, calls } = site(() => new Response('', { status: 200 }));
    assert.equal((await client.delete('/wp/v2/posts/5', { force: true })).data, null);
    assert.equal(calls.at(-1)?.method, 'DELETE');
    assert.equal(calls.at(-1)?.url.searchParams.get('force'), 'true');
  });

  it('reject a route with parameters or a way out of the API', async () => {
    const { client, calls } = site(() => json([]));
    for (const route of ['wp/v2/posts', '/wp/v2/posts?status=any', '/wp/v2/../x']) {
      await assert.rejects(client.get(route), failsWith('request-invalid'));
    }
    assert.equal(calls.length, 0);
  });

  it('time out, with a warning after a write', async () => {
    const hanging = new WpClient({
      url: SITE,
      credentials,
      restPath: '/wp-json/',
      timeoutMs: 20,
      fetch: ((_input: unknown, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          // keeps the process alive: the timer of AbortSignal.timeout does not
          const alive = setInterval(() => {}, 1000);
          init.signal?.addEventListener('abort', () => {
            clearInterval(alive);
            reject(init.signal?.reason as Error);
          });
        })) as typeof fetch,
    });
    await assert.rejects(hanging.get('/wp/v2/posts'), failsWith('timeout', /within 0\.02 s\.$/));
    await assert.rejects(hanging.post('/wp/v2/posts', {}), failsWith('timeout', /may still have carried it out/));
  });
});

describe('errors', () => {
  const failing = (answer: () => Response, options: Partial<WpClientOptions> = {}): Promise<unknown> =>
    site(answer, options).client.get('/wp/v2/posts');

  it('401 with a wrong password points to the application password and the role', async () => {
    await assert.rejects(
      failing(() => wpError(401, 'incorrect_password', '<strong>Error:</strong> Wrong.')),
      (error) => {
        failsWith('unauthorized', /HTTP 401\): incorrect_password: Error: Wrong\. Hint:.*application password.*role/)(error);
        assert.equal((error as WpError).status, 401);
        assert.equal((error as WpError).wpCode, 'incorrect_password');
        assert.equal((error as WpError).wpMessage, '<strong>Error:</strong> Wrong.');
        return true;
      },
    );
  });

  it('401 as if nobody signed in points to the password and to the Authorization header', async () => {
    await assert.rejects(failing(() => wpError(401, 'rest_not_logged_in')), failsWith('unauthorized', /application password.*drops the Authorization header/));
  });

  it('401 without credentials says so', async () => {
    const anonymous = new WpClient({ url: SITE, restPath: '/wp-json/', fetch: (async () => wpError(401, 'rest_not_logged_in')) as typeof fetch });
    await assert.rejects(anonymous.get('/wp/v2/posts'), failsWith('unauthorized', /needs credentials/));
  });

  it('403 points to the role', async () => {
    await assert.rejects(failing(() => wpError(403, 'rest_cannot_create')), failsWith('forbidden', /rest_cannot_create.*role/));
    await assert.rejects(failing(() => html(403)), failsWith('forbidden', /no WordPress error.*firewall/));
  });

  it('404 tells a missing item, a missing route and a wrong path apart', async () => {
    await assert.rejects(failing(() => wpError(404, 'rest_post_invalid_id')), failsWith('not-found', /rest_post_invalid_id: Message$/));
    await assert.rejects(failing(() => wpError(404, 'rest_no_route')), failsWith('not-found', /no such REST route/));
    await assert.rejects(failing(() => html(404)), failsWith('not-found', /REST path/));
  });

  it('others pass the WordPress code through', async () => {
    await assert.rejects(failing(() => wpError(400, 'rest_invalid_param')), failsWith('http', /HTTP 400\): rest_invalid_param: Message$/));
    await assert.rejects(failing(() => html(502)), failsWith('http', /HTTP 502/));
  });

  it('an answer that is not JSON is an error', async () => {
    await assert.rejects(failing(() => new Response('Warning: x{"id":1}')), failsWith('response-invalid', /not valid JSON/));
  });

  it('never repeat the password, even when the server does', async () => {
    const echo = `you sent ${PASSWORD}, ${PASSWORD.replaceAll(' ', '')} and ${BASIC}`;
    await assert.rejects(failing(() => wpError(401, 'echo', echo)), failsWith('unauthorized', /\[redacted\], \[redacted\] and \[redacted\]/));
    await assert.rejects(
      answering(() => { throw new Error(echo); }).get('/wp/v2/posts'),
      failsWith('network', /\[redacted\]/),
    );
  });
});

describe('collections', () => {
  const term = (id: number): object => ({ id, name: `Q&amp;A &#8211; ${id}`, slug: `t${id}`, count: 1 });
  const paged = (total: number, withHeaders: boolean): ReturnType<typeof site> =>
    site(({ url }) => {
      const page = Number(url.searchParams.get('page'));
      const size = Number(url.searchParams.get('per_page'));
      const items = Array.from({ length: Math.max(0, Math.min(size, total - (page - 1) * size)) }, (_, i) => term((page - 1) * size + i + 1));
      return json(items, 200, withHeaders ? { 'X-WP-Total': String(total), 'X-WP-TotalPages': String(Math.ceil(total / size)) } : {});
    });

  for (const withHeaders of [true, false]) {
    it(`read all pages ${withHeaders ? 'by the headers' : 'without the headers'}`, async () => {
      const { client, calls } = paged(250, withHeaders);
      const tags = await listTags(client);
      assert.deepEqual(tags.map((tag) => tag.id), Array.from({ length: 250 }, (_, i) => i + 1));
      assert.equal(tags[0]?.name, 'Q&A – 1');
      assert.equal(calls.length, 2 + 3);
    });
  }

  it('stop after a full last page and cope with an empty list', async () => {
    const full = paged(100, true);
    assert.equal((await listCategories(full.client)).length, 100);
    assert.equal(full.calls.length, 2 + 1);
    const empty = paged(0, true);
    assert.deepEqual(await listAuthors(empty.client), []);
    assert.equal(empty.calls.at(-1)?.url.searchParams.get('who'), 'authors');
  });

  it('expose the totals', async () => {
    const response = await paged(250, true).client.get('/wp/v2/tags', { per_page: 100, page: 1 });
    assert.equal(response.total, 250);
    assert.equal(response.totalPages, 3);
  });

  it('refuse an answer that is not a list', async () => {
    await assert.rejects(listTags(site(() => json({ a: 1 })).client), failsWith('response-invalid', /expected a list/));
  });
});

describe('whoami', () => {
  const me = { id: 3, name: 'Tom &amp; Co', slug: 'tom', roles: ['author'], capabilities: { edit_posts: true, upload_files: true, publish_posts: true } };

  it('reports the user, the rights, the REST path and the version', async () => {
    const { client, calls } = site(() => json(me));
    assert.deepEqual(await whoami(client), {
      user: { id: 3, name: 'Tom & Co', slug: 'tom', roles: ['author'] },
      can: {
        createPosts: true,
        uploadMedia: true,
        publishPosts: true,
        editOthersPosts: false,
        manageCategories: false,
        unfilteredHtml: false,
      },
      restPath: '?rest_route=',
      wordpressVersion: undefined,
    });
    assert.equal(calls[2]?.url.searchParams.get('context'), 'edit');
    assert.equal(calls.at(-1)?.headers.get('Authorization'), null);
  });

  it('finds the version among several generator tags', async () => {
    const page = '<meta name="generator" content="Shop 9.1"><meta name="generator" content="WordPress 7.1.5" />';
    const client = new WpClient({
      url: SITE,
      credentials,
      restPath: '/wp-json/',
      fetch: (async (input: unknown) => (String(input).includes('users/me') ? json(me) : new Response(page))) as typeof fetch,
    });
    assert.equal((await whoami(client)).wordpressVersion, '7.1.5');
  });

  it('refuses an answer without a user', async () => {
    await assert.rejects(whoami(site(() => json(null)).client), failsWith('response-invalid'));
  });
});

describe('upload', () => {
  const data = new Uint8Array([1, 2, 3]);

  it('sends the raw file and then its texts', async () => {
    const { client, calls } = site(() => json({ id: 9, source_url: `${SITE}/a.webp` }, 201));
    assert.deepEqual(await uploadMedia(client, { filename: 'a.webp', data, alt: 'Alt', caption: 'Caption' }), { id: 9, url: `${SITE}/a.webp` });
    const [file, texts] = calls.slice(2);
    assert.equal(file?.headers.get('Content-Type'), 'image/webp');
    assert.equal(file?.headers.get('Content-Disposition'), 'attachment; filename="a.webp"');
    assert.equal(file?.body, data);
    assert.equal(texts?.route, '/wp/v2/media/9');
    assert.equal(texts?.body, '{"alt_text":"Alt","caption":"Caption"}');
  });

  it('checks the file name and type first', async () => {
    const { client, calls } = site(() => json({}));
    for (const filename of ['a b.png', 'á.png', 'a".png', '../a.png', '.png', 'a.svg', 'png']) {
      await assert.rejects(uploadMedia(client, { filename, data }), failsWith('request-invalid'), filename);
    }
    assert.equal(calls.length, 0);
  });

  it('reports the media ID when only the texts fail', async () => {
    const { client } = site(({ route }) =>
      route === '/wp/v2/media' ? json({ id: 9, source_url: `${SITE}/a.png` }, 201) : wpError(403, 'rest_cannot_edit'),
    );
    await assert.rejects(uploadMedia(client, { filename: 'a.png', data, alt: 'Alt' }), (error) => {
      failsWith('forbidden', /uploaded as media 9/)(error);
      assert.equal((error as WpError).mediaId, 9);
      return true;
    });
  });
});
