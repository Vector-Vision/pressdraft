import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Language } from '../messages/message.js';
import { sameSite } from '../wp/credentials.js';
import type { StoredLogin } from './secret-store.js';

/** Identifies PressDraft on the approval page of WordPress; the same for every site. */
export const APP_ID = '5d0f3b8e-7c1a-4e6f-9b2d-8a4c6e1f0b37';
export const APP_NAME = 'PressDraft';

export type ApprovalState = 'pending' | 'received' | 'rejected' | 'expired';

export interface ApprovalOptions {
  /** The site the password is for; a password for another site is refused. */
  site: string;
  /** The approval page of the site, from its REST index. */
  approvalUrl: string;
  language: Language;
  /** How long the receiver waits; 30 minutes by default. */
  lifetimeMs?: number;
  /** Keeps the process alive while it waits: in the helper process it is the only work. */
  keepAlive?: boolean;
}

/** How long an approval stays open: the page of a slow site and signing in may take minutes. */
export const APPROVAL_LIFETIME_MS = 30 * 60_000;
const MAX_FAILURES = 10;
const MAX_BODY = 8192;

/**
 * Receives one application password on 127.0.0.1, either from WordPress after the user approves the connection
 * (WordPress 7.0 and later send it to a loopback address over http) or from a form the user fills in by hand.
 * A random port and a random token in every address; one password only, then it closes; it closes anyway after the
 * lifetime (30 minutes). It listens on the loopback address only and answers only requests addressed to it.
 */
export class ApprovalReceiver {
  readonly #server: Server;
  readonly #token = randomBytes(32).toString('base64url');
  readonly #options: ApprovalOptions;
  #port = 0;
  #state: ApprovalState = 'pending';
  #login: StoredLogin | undefined;
  #failures = 0;
  #closedOnRequest = false;
  #timer: NodeJS.Timeout | undefined;
  readonly #waiting = new Set<() => void>();

  private constructor(options: ApprovalOptions) {
    this.#options = options;
    this.#server = createServer((request, response) => {
      this.#answer(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500).end();
      });
    });
  }

  static async start(options: ApprovalOptions): Promise<ApprovalReceiver> {
    const receiver = new ApprovalReceiver(options);
    await new Promise<void>((resolve, reject) => {
      receiver.#server.once('error', reject);
      receiver.#server.listen(0, '127.0.0.1', () => resolve());
    });
    receiver.#port = (receiver.#server.address() as AddressInfo).port;
    receiver.#timer = setTimeout(() => receiver.#finish('expired'), options.lifetimeMs ?? APPROVAL_LIFETIME_MS);
    if (options.keepAlive !== true) {
      receiver.#timer.unref();
      receiver.#server.unref();
    }
    return receiver;
  }

  /** The random port on 127.0.0.1. */
  get port(): number {
    return this.#port;
  }

  /** The random token in every address; the helper keeps it in the approval item for the server. */
  get token(): string {
    return this.#token;
  }

  get state(): ApprovalState {
    return this.#state;
  }

  /** The server asked the helper to stop waiting (/close); it deals with the approval item itself. */
  get closedOnRequest(): boolean {
    return this.#closedOnRequest;
  }

  get site(): string {
    return this.#options.site;
  }

  get #origin(): string {
    return `http://127.0.0.1:${this.#port}`;
  }

  /** The approval page of WordPress; after the approval WordPress sends the password here (WordPress 7.0+). */
  get wordpressLink(): string {
    const back = `${this.#origin}/wordpress?state=${this.#token}`;
    const link = new URL(this.#options.approvalUrl);
    link.searchParams.set('app_name', APP_NAME);
    link.searchParams.set('app_id', APP_ID);
    link.searchParams.set('success_url', back);
    link.searchParams.set('reject_url', `${back}&success=false`);
    return link.href;
  }

  /** The approval page without the way back: WordPress shows the password to be copied (any version). */
  get manualLink(): string {
    const link = new URL(this.#options.approvalUrl);
    link.searchParams.set('app_name', APP_NAME);
    link.searchParams.set('app_id', APP_ID);
    return link.href;
  }

  /** The local page with both ways: the approval in WordPress and a form for a password copied by hand. */
  get formLink(): string {
    return `${this.#origin}/?state=${this.#token}`;
  }

  /** Waits for the password at most this long. */
  async wait(ms: number): Promise<ApprovalState> {
    if (this.#state !== 'pending' || ms <= 0) return this.#state;
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.#waiting.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.#waiting.add(done);
    });
    return this.#state;
  }

  /** The received login, once; the receiver forgets it. */
  take(): StoredLogin | undefined {
    const login = this.#login;
    this.#login = undefined;
    return login;
  }

  close(): void {
    this.#finish(this.#state === 'pending' ? 'expired' : this.#state);
  }

  #finish(state: ApprovalState): void {
    if (this.#state === 'pending') this.#state = state;
    if (this.#timer) clearTimeout(this.#timer);
    this.#server.close();
    this.#server.closeIdleConnections();
    for (const done of [...this.#waiting]) done();
  }

  #accept(login: StoredLogin): void {
    this.#login = login;
    this.#finish('received');
  }

  #isToken(value: string | null | undefined): boolean {
    const expected = Buffer.from(this.#token);
    const given = Buffer.from(value ?? '');
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  #fail(response: ServerResponse, status: number, text: string): void {
    this.#failures += 1;
    this.#send(response, status, this.#page(text));
    if (this.#failures >= MAX_FAILURES) this.#finish('expired');
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Another name for this address (DNS rebinding) or another port is not this receiver.
    if (request.headers.host !== `127.0.0.1:${this.#port}`) {
      response.writeHead(421).end();
      return;
    }
    if (this.#state !== 'pending') {
      this.#send(response, 410, this.#page(this.#text('closed')));
      return;
    }
    const url = new URL(request.url ?? '/', this.#origin);
    if (request.method === 'GET' && url.pathname === '/wordpress') return this.#fromWordPress(url.searchParams, response);
    if (request.method === 'GET' && url.pathname === '/') {
      if (!this.#isToken(url.searchParams.get('state'))) return this.#fail(response, 403, this.#text('token'));
      this.#send(response, 200, this.#formPage());
      return;
    }
    if (request.method === 'POST' && url.pathname === '/form') return this.#fromForm(request, response);
    // For the server, when the receiver runs in a helper process: is it still waiting; stop waiting.
    if (url.pathname === '/status' || url.pathname === '/close') {
      if (!this.#isToken(url.searchParams.get('state'))) return this.#fail(response, 403, this.#text('token'));
      if (url.pathname === '/close' && request.method === 'POST') {
        response.writeHead(204, { Connection: 'close' }).end();
        this.#closedOnRequest = true;
        this.#finish('expired');
        return;
      }
      if (request.method === 'GET') {
        response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' }).end(JSON.stringify({ state: this.#state }));
        return;
      }
    }
    response.writeHead(404).end();
  }

  #fromWordPress(query: URLSearchParams, response: ServerResponse): void {
    if (!this.#isToken(query.get('state'))) return this.#fail(response, 403, this.#text('token'));
    if (query.get('success') === 'false') {
      this.#send(response, 200, this.#page(this.#text('rejected')));
      this.#finish('rejected');
      return;
    }
    const site = query.get('site_url') ?? '';
    const user = query.get('user_login')?.trim() ?? '';
    const password = query.get('password')?.trim() ?? '';
    if (!site || !sameSite(site, this.#options.site)) return this.#fail(response, 400, this.#text('other-site'));
    if (!user || !password) return this.#fail(response, 400, this.#text('incomplete'));
    this.#send(response, 200, this.#page(this.#text('received'), true));
    this.#accept({ user, password });
  }

  async #fromForm(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== this.#origin) return this.#fail(response, 403, this.#text('token'));
    if (!/^application\/x-www-form-urlencoded\b/i.test(request.headers['content-type'] ?? '')) {
      return this.#fail(response, 415, this.#text('incomplete'));
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_BODY) return this.#fail(response, 413, this.#text('incomplete'));
      chunks.push(chunk);
    }
    const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    if (!this.#isToken(form.get('state'))) return this.#fail(response, 403, this.#text('token'));
    const user = form.get('user')?.trim() ?? '';
    const password = form.get('password')?.trim() ?? '';
    if (!user || !password) return this.#fail(response, 400, this.#text('incomplete'));
    this.#send(response, 200, this.#page(this.#text('received')));
    this.#accept({ user, password });
  }

  #send(response: ServerResponse, status: number, html: string): void {
    response.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      Connection: 'close',
    });
    response.end(html);
  }

  #text(key: keyof (typeof PAGES)['en']): string {
    return PAGES[this.#options.language][key];
  }

  /** A short page; `scrub` replaces the address with the password in the history of the browser. */
  #page(text: string, scrub = false): string {
    const script = scrub ? `<script>history.replaceState(null, '', '/done');</script>` : '';
    return `<!DOCTYPE html><html lang="${this.#options.language}"><meta charset="utf-8"><title>PressDraft</title>${STYLE}${script}<main><h1>PressDraft</h1><p>${escape(text)}</p></main></html>`;
  }

  #formPage(): string {
    const t = PAGES[this.#options.language];
    return `<!DOCTYPE html><html lang="${this.#options.language}"><meta charset="utf-8"><title>PressDraft</title>${STYLE}<main>
<h1>PressDraft</h1>
<p>${escape(t.intro.replace('{site}', this.#options.site))}</p>
<h2>${escape(t['way-wordpress'])}</h2>
<p><a href="${escape(this.wordpressLink)}" target="_blank" rel="noreferrer">${escape(t['open-wordpress'])}</a></p>
<h2>${escape(t['way-form'])}</h2>
<p>${escape(t['form-help'])} <a href="${escape(this.manualLink)}" target="_blank" rel="noreferrer">${escape(t['open-manual'])}</a></p>
<form method="post" action="/form" autocomplete="off">
<input type="hidden" name="state" value="${escape(this.#token)}">
<label>${escape(t.user)}<br><input name="user" required autocomplete="off" spellcheck="false"></label>
<label>${escape(t.password)}<br><input name="password" type="password" required autocomplete="off"></label>
<button type="submit">${escape(t.send)}</button>
</form></main></html>`;
  }
}

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

const STYLE =
  '<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:2rem;color:#1d2327;background:#f6f7f7}main{max-width:40rem;margin:auto;background:#fff;padding:1.5rem 2rem;border-radius:8px}label{display:block;margin:.75rem 0}input{width:100%;padding:.4rem;font:inherit;box-sizing:border-box}button{margin-top:.5rem;padding:.5rem 1rem;font:inherit}h2{font-size:1.1rem;margin-top:1.5rem}</style>';

const PAGES = {
  en: {
    intro: 'Connect PressDraft to {site}. Use the WordPress account for the tool, not an administrator: the password is made for whoever is signed in. If this browser is signed in as somebody else, open the links in a private window. Signing in alone is not enough: approve the connection on the approval page.',
    'way-wordpress': 'Approve in WordPress (WordPress 7.0 or later)',
    'open-wordpress': 'Open the approval page',
    'way-form': 'Or copy the password by hand (any version)',
    'form-help': 'Approve the connection on this page, copy the password WordPress shows and enter it here with the user name:',
    'open-manual': 'approval page without the way back',
    user: 'User name',
    password: 'Application password',
    send: 'Hand over to PressDraft',
    received: 'PressDraft received the password; it is not checked or stored yet. Go back to the conversation: the next step of the setup checks the account and stores the password. Do not approve again. You can close this window.',
    rejected: 'The connection was not approved. Nothing was stored. You can close this window.',
    token: 'This link is not valid. Use the link from the conversation.',
    'other-site': 'The password is for another site than the one being set up. It was not taken.',
    incomplete: 'The user name or the password is missing.',
    closed: 'This link is no longer valid. Run the setup again.',
  },
  cs: {
    intro: 'Připojení PressDraftu k webu {site}. Použijte účet WordPressu pro nástroj, ne administrátora: heslo vznikne tomu, kdo je přihlášený. Je-li tento prohlížeč přihlášený jako někdo jiný, otevřete odkazy v anonymním okně. Samotné přihlášení nestačí: připojení na stránce schválení schvalte.',
    'way-wordpress': 'Schválit ve WordPressu (WordPress 7.0 a novější)',
    'open-wordpress': 'Otevřít stránku schválení',
    'way-form': 'Nebo heslo zkopírovat ručně (každá verze)',
    'form-help': 'Na této stránce připojení schvalte, zkopírujte heslo, které WordPress ukáže, a vložte ho sem i s uživatelským jménem:',
    'open-manual': 'stránka schválení bez návratu',
    user: 'Uživatelské jméno',
    password: 'Heslo aplikace',
    send: 'Předat PressDraftu',
    received: 'PressDraft heslo převzal; zatím není ověřené ani uložené. Vraťte se do konverzace: další krok nastavení ověří účet a heslo uloží. Neschvalujte znovu. Okno můžete zavřít.',
    rejected: 'Připojení nebylo schváleno. Nic se neuložilo. Okno můžete zavřít.',
    token: 'Tento odkaz neplatí. Použijte odkaz z konverzace.',
    'other-site': 'Heslo je pro jiný web, než který se nastavuje. Nepřevzalo se.',
    incomplete: 'Chybí uživatelské jméno nebo heslo.',
    closed: 'Tento odkaz už neplatí. Spusťte nastavení znovu.',
  },
} satisfies Record<Language, Record<string, string>>;

/** A password received for a site, kept until it is checked and stored, or known to be useless. */
export interface ReceivedLogin {
  login: StoredLogin;
  /** When it is given up, unless checked. */
  until: number;
  /** The account was checked, but the password could not be stored; it is used from memory. */
  checked: boolean;
}

/**
 * What the server remembers about approvals between calls, by site, in the memory of the process only. A received
 * password must not be lost to a slow answer of the site: WordPress has already made it, and a new approval would
 * leave the old one unused.
 */
export class ApprovalBook {
  readonly receivers = new Map<string, ApprovalReceiver>();
  /** Sites with an approval that did not end in a stored password; WordPress may hold an unused password of it. */
  readonly unfinished = new Set<string>();
  readonly #received = new Map<string, ReceivedLogin>();

  keep(site: string, login: StoredLogin, lifetimeMs: number): ReceivedLogin {
    const entry = { login, until: Date.now() + lifetimeMs, checked: false };
    this.#received.set(site, entry);
    return entry;
  }

  received(site: string): ReceivedLogin | undefined {
    const entry = this.#received.get(site);
    if (entry && !entry.checked && entry.until < Date.now()) {
      this.#received.delete(site);
      return undefined;
    }
    return entry;
  }

  drop(site: string): void {
    this.#received.delete(site);
  }

  forget(site: string): void {
    this.receivers.get(site)?.close();
    this.receivers.delete(site);
    this.#received.delete(site);
    this.unfinished.delete(site);
  }
}
