import type { Credentials } from './credentials.js';
import { WpError } from './errors.js';
import type { WpErrorDetails } from './errors.js';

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

interface RawResponse {
  status: number;
  headers: Headers;
  text: string;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const PER_PAGE = 100; // the maximum WordPress allows
const REST_PATHS: readonly RestPath[] = ['/wp-json/', '?rest_route='];
const LOCAL_HOST = /^(?:localhost|(?:[\w-]+\.)+localhost|127(?:\.\d+){3}|\[::1\])$/;

/** Minimal WordPress REST client: JSON, raw uploads, pagination. It follows no redirects and never retries. */
export class WpClient {
  /** Address of the site without a trailing slash. */
  readonly url: string;
  readonly #credentials: Credentials | undefined;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  #restPath: Promise<RestPath> | undefined;

  constructor(options: WpClientOptions) {
    this.url = siteUrl(options.url, options.credentials !== undefined);
    this.#credentials = options.credentials;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#fetch = options.fetch ?? fetch;
    if (options.restPath) this.#restPath = Promise.resolve(options.restPath);
  }

  get<T>(route: string, query?: Query): Promise<WpResponse<T>> {
    return this.request<T>('GET', route, query ? { query } : {});
  }

  post<T>(route: string, body: unknown, query?: Query): Promise<WpResponse<T>> {
    return this.request<T>('POST', route, query ? { body, query } : { body });
  }

  delete<T>(route: string, query?: Query): Promise<WpResponse<T>> {
    return this.request<T>('DELETE', route, query ? { query } : {});
  }

  /** Reads all pages of a collection. */
  async getAll<T>(route: string, query: Query = {}): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; ; page++) {
      const response = await this.get<T[]>(route, { ...query, per_page: PER_PAGE, page });
      if (!Array.isArray(response.data)) {
        throw new WpError('response-invalid', `GET ${route}: expected a list.`, { status: response.status });
      }
      items.push(...response.data);
      // A proxy may drop the header; then only a page that is not full is surely the last one.
      const last = response.totalPages === undefined ? response.data.length < PER_PAGE : page >= response.totalPages;
      if (last || response.data.length === 0) return items;
    }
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

  /** Reads a page of the site (not the REST API) without credentials. */
  async getPage(): Promise<string> {
    return (await this.#send('GET /', 'GET', `${this.url}/`, {}, undefined)).text;
  }

  async #detectRestPath(): Promise<RestPath> {
    const answers: string[] = [];
    let redirect: string | undefined;
    for (const restPath of REST_PATHS) {
      const url = this.#routeUrl(restPath, '/', { _fields: 'namespaces' });
      let response: RawResponse;
      try {
        response = await this.#send('REST API detection', 'GET', url, {}, undefined);
      } catch (error) {
        if (!(error instanceof WpError && error.code === 'redirect')) throw error;
        redirect ??= error.message;
        answers.push(`${restPath}: redirect`);
        continue;
      }
      if (isRestIndex(response)) return restPath;
      answers.push(`${restPath}: HTTP ${response.status}, not a WordPress REST response`);
    }
    throw new WpError(
      redirect ? 'redirect' : 'rest-not-found',
      redirect ??
        `No WordPress REST API at ${this.url} (${answers.join('; ')}). ` +
          'Check the address of the site and whether a security plugin or the hosting blocks the REST API.',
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
    label: string,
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
        const unsure = method === 'GET' ? '' : ' WordPress may still have carried it out; check before trying again.';
        throw new WpError('timeout', `${label}: no answer from ${this.url} within ${timeoutMs / 1000} s.${unsure}`);
      }
      throw new WpError('network', this.#redact(`${label}: cannot reach ${this.url} (${networkReason(error)}).`));
    }
    if (response.status >= 300 && response.status < 400) {
      const target = redirectTarget(response.headers.get('Location'), url);
      throw new WpError('redirect', this.#redact(`${label}: ${this.url} redirects to ${target}. Use the final address of the site.`), {
        status: response.status,
      });
    }
    return { status: response.status, headers: response.headers, text };
  }

  #parse(label: string, response: RawResponse): unknown {
    if (response.text.trim() === '') return null;
    try {
      return JSON.parse(response.text);
    } catch {
      throw new WpError(
        'response-invalid',
        `${label}: the answer is not valid JSON (HTTP ${response.status}); a plugin may be printing into it.`,
        { status: response.status },
      );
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
    const reason = wp ? `${details.wpCode}: ${plainText(details.wpMessage ?? '')}` : 'no WordPress error in the answer';
    const build = (code: 'unauthorized' | 'forbidden' | 'not-found' | 'http', hint: string): WpError =>
      new WpError(code, `${label} failed (HTTP ${status}): ${reason}${hint && ` Hint: ${hint}`}`, details);

    if (status === 401) return build('unauthorized', this.#unauthorizedHint(wp?.code));
    if (status === 403) {
      return build('forbidden', 'the role of the user does not allow this, or a security plugin or firewall blocks it.');
    }
    if (status === 404) {
      if (wp && wp.code !== 'rest_no_route') return build('not-found', '');
      return build(
        'not-found',
        wp
          ? 'this site has no such REST route; a plugin or a newer WordPress version may be missing.'
          : 'the answer does not come from WordPress; the REST path of the site may have changed.',
      );
    }
    return build('http', '');
  }

  #unauthorizedHint(wpCode: string | undefined): string {
    if (!this.#credentials) return 'this request needs credentials.';
    const check =
      'check the user name and the application password (Users > Profile > Application Passwords; ' +
      'the login password does not work)';
    // WordPress answers this both to wrong credentials and to credentials that never arrived.
    if (wpCode === 'rest_not_logged_in') {
      return (
        `${check}. If they are right, the server drops the Authorization header ` +
        '(Apache: SetEnvIf Authorization "(.*)" HTTP_AUTHORIZATION=$1).'
      );
    }
    return `${check}, and that the role of the user allows this.`;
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
    throw new WpError('url-invalid', 'The address of the site is not a valid URL.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new WpError('url-invalid', 'The address of the site must use the https protocol.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new WpError('url-invalid', 'The address of the site must not contain credentials, a query or a fragment.');
  }
  if (withCredentials && url.protocol === 'http:' && !LOCAL_HOST.test(url.hostname)) {
    throw new WpError('url-insecure', `Refusing to send a password to ${url.origin} unencrypted; use https.`);
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

function checkRoute(route: string): void {
  if (!/^\/[\w\-/%.]*$/.test(route) || route.includes('..')) {
    throw new WpError('request-invalid', `Invalid REST route "${route}"; parameters belong to the query.`);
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
function redirectTarget(location: string | null, base: string): string {
  if (location === null || !URL.canParse(location, base)) return 'an unknown address';
  const { origin, pathname } = new URL(location, base);
  return origin + pathname;
}

function networkReason(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  if (isRecord(cause) && typeof cause['code'] === 'string') return cause['code'];
  return error instanceof Error ? error.message : 'unknown reason';
}
