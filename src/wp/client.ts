import { message } from '../messages/message.js';
import type { Message, MessageKey } from '../messages/message.js';
import type { Credentials } from './credentials.js';
import { WpError } from './errors.js';
import type { WpErrorDetails } from './errors.js';
import { early, Limiter } from './parallel.js';

/** How the site exposes its REST API: pretty permalinks, or the query parameter that always works. */
export type RestPath = '/wp-json/' | '?rest_route=';

export type QueryValue = string | number | boolean | readonly (string | number)[];
export type Query = Readonly<Record<string, QueryValue | undefined>>;

export interface WpClientOptions {
  /** Address of the site, without `/wp-json`. */
  url: string;
  credentials?: Credentials;
  /** Skips the detection, e.g. when the path was detected earlier. */
  restPath?: RestPath;
  /** Limit for one request including reading the response; 30 seconds by default. */
  timeoutMs?: number;
  /** Replaces the global `fetch`, for tests. */
  fetch?: typeof fetch;
  /** How many reads (GET) may run at the same time; 5 by default. Writes are never sent together. */
  readLimit?: number;
}

export interface RequestOptions {
  query?: Query;
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as is; excludes `body`. */
  raw?: { data: Uint8Array; contentType: string; contentDisposition: string };
  timeoutMs?: number;
}

export interface WpResponse<T> {
  status: number;
  data: T;
  /** `X-WP-Total` and `X-WP-TotalPages`, on collections. */
  total: number | undefined;
  totalPages: number | undefined;
}

type Method = 'GET' | 'POST' | 'DELETE';
type HintKey = Extract<MessageKey, `wp.hint-${string}`>;

interface RawResponse {
  status: number;
  headers: Headers;
  text: string;
}

const DEFAULT_TIMEOUT_MS = 30_000;
/** Reads at the same time: a slow site answers several about as fast as one, and a small site is not flooded. */
const DEFAULT_READ_LIMIT = 5;
const PER_PAGE = 100; // the maximum WordPress allows
const REST_PATHS: readonly RestPath[] = ['/wp-json/', '?rest_route='];
/** Whether an address leads to this computer. */
export const isLocal = (url: string): boolean => LOCAL_HOST.test(new URL(url).hostname);

const LOCAL_HOST = /^(?:localhost|(?:[\w-]+\.)+localhost|127(?:\.\d+){3}|\[::1\])$/;

/** Minimal WordPress REST client: JSON, raw uploads, pagination. It follows no redirects and never retries. */
export class WpClient {
  /** Address of the site without a trailing slash. */
  readonly url: string;
  readonly #credentials: Credentials | undefined;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  #restPath: Promise<RestPath> | undefined;
  readonly #reads: Limiter;

  constructor(options: WpClientOptions) {
    this.url = siteUrl(options.url, options.credentials !== undefined);
    this.#credentials = options.credentials;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#fetch = options.fetch ?? fetch;
    if (options.restPath) this.#restPath = Promise.resolve(options.restPath);
    this.#reads = new Limiter(options.readLimit ?? DEFAULT_READ_LIMIT);
  }

  get<T>(route: string, query?: Query): Promise<WpResponse<T>> {
    return this.#reads.run(() => this.request<T>('GET', route, query ? { query } : {}));
  }

  post<T>(route: string, body: unknown, query?: Query): Promise<WpResponse<T>> {
    return this.request<T>('POST', route, query ? { body, query } : { body });
  }

  delete<T>(route: string, query?: Query): Promise<WpResponse<T>> {
    return this.request<T>('DELETE', route, query ? { query } : {});
  }

  /** Reads all pages of a collection; when the first page tells how many there are, the others at the same time. */
  async getAll<T>(route: string, query: Query = {}): Promise<T[]> {
    const readPage = async (page: number): Promise<WpResponse<T[]>> => {
      const response = await this.get<T[]>(route, { ...query, per_page: PER_PAGE, page });
      if (!Array.isArray(response.data)) {
        throw new WpError('response-invalid', message('wp.not-list', { request: `GET ${route}` }), { status: response.status });
      }
      return response;
    };
    const first = await readPage(1);
    const items: T[] = [...first.data];
    if (first.totalPages !== undefined && first.data.length > 0) {
      const rest = Array.from({ length: Math.max(0, first.totalPages - 1) }, (_, index) => early(readPage(index + 2)));
      for (const page of rest) items.push(...(await page).data);
      return items;
    }
    // A proxy may drop the header; then only a page that is not full is surely the last one.
    for (let page = 2, last = first; last.data.length === PER_PAGE; page++) {
      last = await readPage(page);
      items.push(...last.data);
    }
    return items;
  }

  async request<T>(method: Method, route: string, options: RequestOptions = {}): Promise<WpResponse<T>> {
    checkRoute(route);
    const url = this.#routeUrl(await this.restPath(), route, options.query);
    const headers: Record<string, string> = {};
    let body: string | Uint8Array | undefined;
    if (options.raw) {
      headers['Content-Type'] = options.raw.contentType;
      headers['Content-Disposition'] = options.raw.contentDisposition;
      body = options.raw.data;
    } else if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      body = JSON.stringify(options.body);
    }
    if (this.#credentials) headers['Authorization'] = this.#credentials.authorization();

    const label = `${method} ${route}`;
    const response = await this.#send(label, method, url, headers, body, options.timeoutMs);
    if (response.status < 200 || response.status > 299) throw this.#httpError(label, response);
    return {
      status: response.status,
      data: this.#parse(label, response) as T,
      total: numberHeader(response.headers, 'X-WP-Total'),
      totalPages: numberHeader(response.headers, 'X-WP-TotalPages'),
    };
  }

  /**
   * The way to the REST API that works on this site; detected once per client. The detection sends no
   * credentials, so the password never reaches a server that does not answer like WordPress.
   */
  restPath(): Promise<RestPath> {
    this.#restPath ??= this.#detectRestPath().catch((error: unknown) => {
      this.#restPath = undefined; // the site may be back for the next request
      throw error;
    });
    return this.#restPath;
  }

  /**
   * The page where a person signed in to WordPress approves a new application password, as the REST index names it;
   * read without credentials. Null when the site does not offer application passwords (no https, or switched off);
   * undefined for an address on another host than the site, which is not passed on.
   */
  async passwordApprovalUrl(): Promise<string | null | undefined> {
    const url = this.#routeUrl(await this.restPath(), '/', { _fields: 'authentication' });
    const response = await this.#send(message('wp.rest-detection'), 'GET', url, {}, undefined);
    const data: unknown = this.#parse('GET /', response);
    const authentication = isRecord(data) ? data['authentication'] : undefined;
    const passwords = isRecord(authentication) ? authentication['application-passwords'] : undefined;
    const endpoints = isRecord(passwords) ? passwords['endpoints'] : undefined;
    const approval = isRecord(endpoints) ? endpoints['authorization'] : undefined;
    if (typeof approval !== 'string') return null;
    try {
      const found = new URL(approval);
      return found.host === new URL(this.url).host && /^https?:$/.test(found.protocol) ? found.href : undefined;
    } catch {
      return undefined;
    }
  }

  /** Reads a page of the site (not the REST API) without credentials. */
  async getPage(): Promise<string> {
    return (await this.#send('GET /', 'GET', `${this.url}/`, {}, undefined)).text;
  }

  async #detectRestPath(): Promise<RestPath> {
    const answers: Message[] = [];
    let redirect: Message | undefined;
    for (const restPath of REST_PATHS) {
      const url = this.#routeUrl(restPath, '/', { _fields: 'namespaces' });
      let response: RawResponse;
      try {
        response = await this.#send(message('wp.rest-detection'), 'GET', url, {}, undefined);
      } catch (error) {
        if (!(error instanceof WpError && error.code === 'redirect')) throw error;
        redirect ??= error.text;
        answers.push(message('wp.rest-redirect', { path: restPath }));
        continue;
      }
      if (isRestIndex(response)) return restPath;
      answers.push(message('wp.rest-answer', { path: restPath, status: response.status }));
    }
    throw new WpError(
      redirect ? 'redirect' : 'rest-not-found',
      redirect ?? message('wp.rest-not-found', { url: this.url, answers }),
    );
  }

  #routeUrl(restPath: RestPath, route: string, query: Query = {}): string {
    const parameters = new URLSearchParams();
    if (restPath === '?rest_route=') parameters.set('rest_route', route);
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) parameters.set(name, Array.isArray(value) ? value.join(',') : String(value));
    }
    const path = restPath === '/wp-json/' ? `/wp-json${route}` : '/';
    const search = parameters.toString();
    return `${this.url}${path}${search ? `?${search}` : ''}`;
  }

  async #send(
    label: string | Message,
    method: Method,
    url: string,
    headers: Record<string, string>,
    body: string | Uint8Array | undefined,
    timeoutMs = this.#timeoutMs,
  ): Promise<RawResponse> {
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await this.#fetch(url, {
        method,
        headers: { Accept: 'application/json', 'User-Agent': 'pressdraft', ...headers },
        // A followed redirect would turn POST into GET and could carry the password elsewhere.
        redirect: 'manual',
        signal,
        ...(body === undefined ? {} : { body }),
      });
      text = await response.text();
    } catch (error) {
      if (signal.aborted) {
        const values = { request: label, url: this.url, seconds: timeoutMs / 1000 };
        throw new WpError('timeout', method === 'GET' ? message('wp.timeout', values) : message('wp.timeout-write', values));
      }
      const reason = this.#redact(networkReason(error));
      throw new WpError('network', message('wp.network', { request: label, url: this.url, reason }));
    }
    if (response.status >= 300 && response.status < 400) {
      const address = redirectTarget(response.headers.get('Location'), url);
      const target = address === undefined ? message('wp.redirect-unknown') : this.#redact(address);
      throw new WpError('redirect', message('wp.redirect', { request: label, url: this.url, target }), { status: response.status });
    }
    return { status: response.status, headers: response.headers, text };
  }

  #parse(label: string, response: RawResponse): unknown {
    if (response.text.trim() === '') return null;
    try {
      return JSON.parse(response.text);
    } catch {
      const { status } = response;
      throw new WpError('response-invalid', message('wp.not-json', { request: label, status }), { status });
    }
  }

  #httpError(label: string, response: RawResponse): WpError {
    const { status } = response;
    const wp = restError(response.text);
    const details: WpErrorDetails = { status };
    if (wp) {
      details.wpCode = this.#redact(wp.code);
      details.wpMessage = this.#redact(wp.message);
    }
    const reason = wp ? `${details.wpCode}: ${plainText(details.wpMessage ?? '')}` : message('wp.no-reason');
    const build = (code: 'unauthorized' | 'forbidden' | 'not-found' | 'http', hint?: HintKey): WpError => {
      const values = { request: label, status, reason };
      const text = hint ? message('wp.failed-hint', { ...values, hint: message(hint) }) : message('wp.failed', values);
      return new WpError(code, text, details);
    };

    if (status === 401) return build('unauthorized', this.#unauthorizedHint(wp?.code));
    if (status === 403) return build('forbidden', 'wp.hint-forbidden');
    if (status === 404) {
      if (wp && wp.code !== 'rest_no_route') return build('not-found');
      return build('not-found', wp ? 'wp.hint-no-route' : 'wp.hint-not-wordpress');
    }
    return build('http');
  }

  #unauthorizedHint(wpCode: string | undefined): HintKey {
    if (!this.#credentials) return 'wp.hint-no-credentials';
    // WordPress answers this both to wrong credentials and to credentials that never arrived.
    return wpCode === 'rest_not_logged_in' ? 'wp.hint-credentials-or-header' : 'wp.hint-credentials-or-role';
  }

  #redact(text: string): string {
    return this.#credentials ? this.#credentials.redact(text) : text;
  }
}

function siteUrl(address: string, withCredentials: boolean): string {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    // The address is not repeated: it could contain a password.
    throw new WpError('url-invalid', message('wp.url-invalid'));
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new WpError('url-invalid', message('wp.url-protocol'));
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new WpError('url-invalid', message('wp.url-extra'));
  }
  if (withCredentials && url.protocol === 'http:' && !LOCAL_HOST.test(url.hostname)) {
    throw new WpError('url-insecure', message('wp.url-insecure', { url: url.origin }));
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

function checkRoute(route: string): void {
  if (!/^\/[\w\-/%.]*$/.test(route) || route.includes('..')) {
    throw new WpError('request-invalid', message('wp.route-invalid', { route }));
  }
}

function isRestIndex(response: RawResponse): boolean {
  if (response.status === 200) {
    try {
      const data: unknown = JSON.parse(response.text);
      const namespaces = isRecord(data) ? data['namespaces'] : undefined;
      return Array.isArray(namespaces) && namespaces.includes('wp/v2');
    } catch {
      return false; // a theme answering /wp-json/ with its home page
    }
  }
  // Some sites close the REST API to anonymous visitors, with a WordPress REST error.
  return (response.status === 401 || response.status === 403) && restError(response.text) !== undefined;
}

function restError(text: string): { code: string; message: string } | undefined {
  try {
    const data: unknown = JSON.parse(text);
    if (isRecord(data) && typeof data['code'] === 'string' && typeof data['message'] === 'string') {
      return { code: data['code'], message: data['message'] };
    }
  } catch {
    // not JSON
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** WordPress puts markup into some error messages. */
function plainText(html: string): string {
  return html.replace(/<[^>]*>/g, '').trim();
}

function numberHeader(headers: Headers, name: string): number | undefined {
  const value = headers.get(name);
  return value !== null && /^\d+$/.test(value) ? Number(value) : undefined;
}

/** Origin and path only: a query could carry a token. */
function redirectTarget(location: string | null, base: string): string | undefined {
  if (location === null || !URL.canParse(location, base)) return undefined;
  const { origin, pathname } = new URL(location, base);
  return origin + pathname;
}

function networkReason(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  if (isRecord(cause) && typeof cause['code'] === 'string') return cause['code'];
  return error instanceof Error ? error.message : 'unknown reason';
}
