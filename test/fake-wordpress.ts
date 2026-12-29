import { Credentials, USED_BLOCKS, WpClient } from '../src/index.js';

export interface FakePost {
  id: number;
  status: string;
  slug: string;
  title: string;
  excerpt: string;
  content: string;
  categories: number[];
  tags: number[];
  featured_media: number;
  author: number;
  coauthors: number[];
  modified: string;
}

export interface FakeMedia {
  id: number;
  source_url: string;
  alt_text: string;
  caption?: string;
  /** WordPress names an upload after its file, without the extension. */
  title: string;
  date_gmt: string;
}

interface Revision {
  author: number;
  modified_gmt: string;
}

type Body = Record<string, unknown>;

export const SITE = 'https://blog.example.invalid';

/** The part of WordPress the article workflow uses, in memory. `writes` lists every request that is not a GET. */
export class FakeWordPress {
  readonly posts = new Map<number, FakePost>();
  readonly media = new Map<number, FakeMedia>();
  readonly revisions = new Map<number, Revision[]>();
  readonly writes: { method: string; route: string; body: Body }[] = [];
  categories = [
    { id: 11, name: 'Weather', slug: 'weather', count: 1, parent: 0 },
    { id: 12, name: 'Q&amp;A', slug: 'q-a', count: 1, parent: 0 },
    { id: 13, name: 'News', slug: 'news', count: 0, parent: 0 },
    { id: 14, name: 'News', slug: 'weather-news', count: 0, parent: 11 },
  ];
  tags = [{ id: 21, name: 'stations', slug: 'stations', count: 1 }];
  users = [
    { id: 1, name: 'Eva', slug: 'eva' },
    { id: 2, name: 'Writer', slug: 'writer' },
  ];
  /** Terms of the Co-Authors Plus plugin; undefined without it. */
  coauthors: { id: number; slug: string }[] | undefined;
  canEditOthers = true;
  /** Where the REST index says application passwords are approved; null: the site does not offer them. */
  passwordApproval: string | null = `${SITE}/wp-admin/authorize-application.php`;
  capabilities: Record<string, boolean> = { edit_posts: true, upload_files: true };
  roles = ['editor'];
  /** In the generator tag of the home page; undefined: hidden. */
  version: string | undefined;
  /** The application password the request was made with, as WordPress names it. */
  readonly passwordUuid = '0f5b9c2e-1d3a-4b6c-8e7f-9a0b1c2d3e4f';
  blockTypes: string[] = [...USED_BLOCKS];
  fixedTables = true;
  /** Runs before a request is answered; may change the site or answer itself. */
  intercept: ((method: string, route: string) => Response | undefined) | undefined;
  /** Mimics the notation WordPress stores for users without the right to unfiltered HTML. */
  rewriteOnSave: (content: string) => string = (content) => content;
  private nextId = 101;
  private clock = Date.UTC(2030, 0, 1);

  /** A slow site: every request is answered this much later. */
  delayMs = 0;

  /** Requests for which this returns true get no answer, until the client gives up (its timeout). */
  hang: ((method: string, route: string) => boolean) | undefined;

  /**
   * Requests for which this returns true are carried out, but their answer never comes: as when the process that sent
   * them ends in the middle.
   */
  hangAfter: ((method: string, route: string) => boolean) | undefined;

  /** Requests for which this returns true are carried out, and then answered with an error of the server (500). */
  failAfter: ((method: string, route: string) => boolean) | undefined;

  /** Requests made, including those that got no answer. */
  requests = 0;

  /** Requests of a slow site waiting for their answer now, and the most there ever were: reads, and writes. */
  waiting = { reads: 0, writes: 0 };
  mostWaiting = { reads: 0, writes: 0 };

  /** Reads (GET) that fail with an error of the server, before anything is answered. */
  failRead: ((route: string) => boolean) | undefined;

  readonly fetch = ((input: unknown, init: RequestInit) => {
    this.requests += 1;
    const url = new URL(String(input));
    const route = url.searchParams.get('rest_route') ?? '';
    if ((init.method ?? 'GET') === 'GET' && this.failRead?.(route) === true) return error(500, 'read_failed');
    if (this.failAfter?.(init.method ?? 'GET', route) === true) {
      this.answer(url, init);
      return error(500, 'hook_failed');
    }
    const carried = this.hangAfter?.(init.method ?? 'GET', route) === true;
    if (carried) this.answer(url, init);
    if (carried || this.hang?.(init.method ?? 'GET', route)) {
      return new Promise((_resolve, reject) => {
        // The timer of AbortSignal.timeout does not keep Node running; in the server the MCP connection does.
        const alive = setInterval(() => undefined, 1000);
        init.signal?.addEventListener('abort', () => {
          clearInterval(alive);
          reject(init.signal?.reason as Error);
        });
      });
    }
    if (this.delayMs > 0) {
      const kind = (init.method ?? 'GET') === 'GET' ? 'reads' : 'writes';
      this.waiting[kind] += 1;
      this.mostWaiting[kind] = Math.max(this.mostWaiting[kind], this.waiting[kind]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.waiting[kind] -= 1;
          resolve(this.answer(url, init));
        }, this.delayMs);
        init.signal?.addEventListener('abort', () => {
          this.waiting[kind] -= 1;
          clearTimeout(timer);
          reject(init.signal?.reason as Error);
        });
      });
    }
    return Promise.resolve(this.answer(url, init));
  }) as typeof fetch;

  readonly client = new WpClient({
    url: SITE,
    credentials: new Credentials('writer', 'secret'),
    restPath: '?rest_route=',
    fetch: this.fetch,
  });

  get post(): FakePost {
    const post = [...this.posts.values()][0];
    if (!post) throw new Error('no post');
    return post;
  }

  /** Somebody edits the post in the WordPress editor. */
  editByHand(change: Partial<FakePost>, author = 1): void {
    Object.assign(this.post, change, { modified: this.tick() });
    this.addRevision(this.post, author);
  }

  tick(): string {
    this.clock += 60_000;
    return new Date(this.clock).toISOString().slice(0, 19);
  }

  private addRevision(post: FakePost, author: number): void {
    this.revisions.set(post.id, [{ author, modified_gmt: post.modified }, ...(this.revisions.get(post.id) ?? [])]);
  }

  /** The user names of the logins requests were made with, in order; null without one. */
  readonly logins: (string | null)[] = [];

  private answer(url: URL, init: RequestInit): Response {
    const method = init.method ?? 'GET';
    const authorization = new Headers(init.headers).get('Authorization');
    if (url.searchParams.has('rest_route') && url.searchParams.get('rest_route') !== '/') {
      this.logins.push(authorization ? Buffer.from(authorization.replace(/^Basic /, ''), 'base64').toString('utf8').split(':')[0] ?? null : null);
    }
    const route = url.searchParams.get('rest_route') ?? '';
    const intercepted = this.intercept?.(method, route);
    if (intercepted) return intercepted;
    if (!url.searchParams.has('rest_route')) {
      const generator = this.version ? `<meta name="generator" content="WordPress ${this.version}">` : '';
      return new Response(`<!DOCTYPE html><title>Home</title>${generator}`);
    }
    if (route === '/') {
      const passwords = this.passwordApproval && { 'application-passwords': { endpoints: { authorization: this.passwordApproval } } };
      return json({ namespaces: ['wp/v2'], authentication: passwords || [] });
    }
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Body) : {};
    if (method !== 'GET') this.writes.push({ method, route, body });

    const [, , , collection = '', rawId, sub] = route.split('/');
    const id = Number(rawId);
    const query = url.searchParams;
    const write = method === 'POST';
    switch (collection) {
      case 'users':
        if (rawId === 'me' && sub === 'application-passwords') return json({ uuid: this.passwordUuid });
        if (rawId === 'me') {
          return json({ ...this.users[1], roles: this.roles, capabilities: { ...this.capabilities, edit_others_posts: this.canEditOthers } });
        }
        return rawId ? json(this.users.find((user) => user.id === id)) : json(this.users);
      case 'block-types':
        return json(
          this.blockTypes.map((name) =>
            name === 'core/table' ? { name, attributes: { hasFixedLayout: { type: 'boolean', default: this.fixedTables } } } : { name },
          ),
        );
      case 'categories':
        return json(this.categories);
      case 'tags':
        if (!write) return json(this.tags);
        this.tags.push({ id: this.nextId, name: String(body['name']), slug: `tag-${this.nextId}`, count: 0 });
        return json({ id: this.nextId++ }, 201);
      case 'coauthors':
        if (!this.coauthors) return error(404, 'rest_no_route');
        return json(this.coauthors.filter((term) => term.slug === query.get('slug')));
      case 'media':
        return this.answerMedia(write, rawId === undefined ? undefined : id, body, new Headers(init.headers), query.get('search'));
      case 'posts':
        if (sub === 'revisions') return json((this.revisions.get(id) ?? []).slice(0, 1));
        return this.answerPosts(write, rawId === undefined ? undefined : id, body, query.get('slug'));
      default:
        return error(404, 'rest_no_route');
    }
  }

  private answerMedia(write: boolean, id: number | undefined, body: Body, headers: Headers, search: string | null): Response {
    const shown = (item: FakeMedia): object => ({ ...item, title: { raw: item.title, rendered: item.title }, caption: { raw: item.caption ?? '' } });
    if (id === undefined && !write) {
      return json([...this.media.values()].filter((item) => item.title.toLowerCase().includes((search ?? '').toLowerCase())).map(shown));
    }
    if (id === undefined) {
      const filename = /filename="(.*)"/.exec(headers.get('Content-Disposition') ?? '')?.[1] ?? '';
      const taken = [...this.media.values()].some((item) => item.source_url.endsWith(`/${filename}`));
      const stored = taken ? filename.replace(/(\.[^.]*)$/, '-1$1') : filename;
      const item = { id: this.nextId++, source_url: `${SITE}/uploads/${stored}`, alt_text: '', title: stored.replace(/\.[^.]*$/, ''), date_gmt: this.tick() };
      this.media.set(item.id, item);
      return json(shown(item), 201);
    }
    const item = this.media.get(id);
    if (!item) return error(404, 'rest_post_invalid_id');
    if (write && body['alt_text'] !== undefined) item.alt_text = String(body['alt_text']);
    if (write && body['caption'] !== undefined) item.caption = String(body['caption']);
    return json(shown(item));
  }

  private answerPosts(write: boolean, id: number | undefined, body: Body, slug: string | null): Response {
    if (!write && id === undefined) return json([...this.posts.values()].filter((post) => post.slug === slug));
    let post = id === undefined ? undefined : this.posts.get(id);
    if (id !== undefined && !post) return error(404, 'rest_post_invalid_id');
    if (write) {
      post ??= {
        id: this.nextId++,
        status: 'draft',
        slug: '',
        title: '',
        excerpt: '',
        content: '',
        categories: [],
        tags: [],
        featured_media: 0,
        author: 2,
        coauthors: [],
        modified: '',
      };
      Object.assign(post, body, { modified: this.tick() });
      if (typeof body['content'] === 'string') post.content = this.rewriteOnSave(body['content']);
      this.posts.set(post.id, post);
      this.addRevision(post, 2);
    }
    if (!post) return error(404, 'rest_post_invalid_id');
    const { modified, title, excerpt, content, ...rest } = post;
    return json({
      ...rest,
      link: `${SITE}/?p=${post.id}`,
      modified_gmt: modified,
      title: { raw: title },
      excerpt: { raw: excerpt },
      content: { raw: content },
    });
  }
}

const json = (data: unknown, status = 200): Response => new Response(JSON.stringify(data), { status });
export const error = (status: number, code: string): Response => json({ code, message: code, data: { status } }, status);
