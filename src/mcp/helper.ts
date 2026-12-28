import { spawn } from 'node:child_process';
import type { Language } from '../messages/message.js';
import { ApprovalReceiver } from './approval.js';
import type { ApprovalItems, StoredLogin } from './secret-store.js';

/**
 * Some clients (e.g. NEXI Studio) start the server for every answer and end it afterwards. The receiver of an
 * approval must outlive that: the user approves in the browser after the answer has ended. So it runs in a small
 * helper process of its own, started from the same file with --approval-helper. The helper receives one password,
 * puts it into the approval item of the password store and ends; the next call of setup checks the account and
 * stores the login as usual. Nothing goes into a file or onto a command line: the request comes through stdin, the
 * random port and token are in memory and in the approval item only.
 */
export const HELPER_FLAG = '--approval-helper';

/** What the server asks the helper for. */
export interface HelperRequest {
  site: string;
  approvalUrl: string;
  language: Language;
  lifetimeMs: number;
  /** Whether WordPress sends the password back by itself (7.0 and later); otherwise the form is the way. */
  direct: boolean;
}

/** The approval item of a site: an approval waiting in a helper, a received password, or how it ended. */
export type ApprovalRecord =
  | { v: 1; state: 'pending'; pid: number; port: number; token: string; until: number; wordpress: string; form: string; direct: boolean }
  | { v: 1; state: 'received'; user: string; password: string; at: number }
  | { v: 1; state: 'rejected' | 'expired'; at: number };

export function parseRecord(text: string | undefined): ApprovalRecord | undefined {
  if (text === undefined) return undefined;
  try {
    const data = JSON.parse(text) as Record<string, unknown>;
    if (data['v'] !== 1) return undefined;
    const number = (key: string): boolean => Number.isSafeInteger(data[key]);
    const string = (key: string): boolean => typeof data[key] === 'string' && data[key] !== '';
    switch (data['state']) {
      case 'pending':
        return ['pid', 'port', 'until'].every(number) && ['token', 'wordpress', 'form'].every(string) ? (data as ApprovalRecord) : undefined;
      case 'received':
        return string('user') && string('password') ? (data as ApprovalRecord) : undefined;
      case 'rejected':
      case 'expired':
        return data as ApprovalRecord;
      default:
        return undefined;
    }
  } catch {
    return undefined;
  }
}

/** What the helper reports to the server once it listens. */
export interface HelperStarted {
  pid: number;
  port: number;
  token: string;
  wordpress: string;
  form: string;
}

/**
 * Runs in the helper process. Starts the receiver, writes the pending approval item, reports the links, waits for
 * one password and writes it into the approval item, or writes how the approval ended. Then the process may end.
 */
export async function serveApproval(request: HelperRequest, items: ApprovalItems, report: (started: HelperStarted) => void): Promise<ApprovalRecord['state']> {
  const receiver = await ApprovalReceiver.start({ site: request.site, approvalUrl: request.approvalUrl, language: request.language, lifetimeMs: request.lifetimeMs, keepAlive: true });
  const token = receiver.token;
  const started: HelperStarted = { pid: process.pid, port: receiver.port, token, wordpress: receiver.wordpressLink, form: receiver.formLink };
  const pending: ApprovalRecord = { v: 1, state: 'pending', ...started, until: Date.now() + request.lifetimeMs, direct: request.direct };
  try {
    await items.write(request.site, JSON.stringify(pending));
  } catch (error) {
    receiver.close();
    throw error;
  }
  report(started);
  const state = await receiver.wait(request.lifetimeMs + 1000);
  if (receiver.closedOnRequest) return 'expired'; // the server that closed it deletes the approval item
  const login: StoredLogin | undefined = state === 'received' ? receiver.take() : undefined;
  const at = Date.now();
  const record: ApprovalRecord = login ? { v: 1, state: 'received', ...login, at } : { v: 1, state: state === 'rejected' ? 'rejected' : 'expired', at };
  try {
    await items.write(request.site, JSON.stringify(record));
  } finally {
    receiver.close();
  }
  return record.state;
}

/** The entry of the helper process: one request in stdin, one line out, then it lives until the approval ends. */
export async function runHelper(items: ApprovalItems | undefined): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) chunks.push(chunk);
  const out = (data: object): void => {
    process.stdout.on('error', () => undefined); // the server has gone already
    process.stdout.write(`${JSON.stringify(data)}\n`);
    process.stdout.end();
  };
  try {
    if (!items) throw new Error('no password store');
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8')) as HelperRequest;
    // Whatever happens, the helper does not outlive its approval.
    setTimeout(() => process.exit(0), request.lifetimeMs + 60_000).unref();
    await serveApproval(request, items, (started) => out({ ok: true, ...started }));
  } catch (error) {
    out({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
  process.exit(0);
}

/**
 * Starts the helper detached from the server, so that it outlives it, and returns what it reported. The same
 * program runs it: the binary of Node.js or of the app (ELECTRON_RUN_AS_NODE), with the file of the server.
 */
export function startHelper(entry: string, request: HelperRequest, timeoutMs = 30_000): Promise<HelperStarted> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...(process.versions['electron'] !== undefined && { ELECTRON_RUN_AS_NODE: '1' }) };
    const child = spawn(process.execPath, [entry, HELPER_FLAG], { detached: true, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env });
    let text = '';
    const timer = setTimeout(() => finish(new Error('the helper did not start in time')), timeoutMs);
    const finish = (result: Error | HelperStarted): void => {
      clearTimeout(timer);
      child.stdout?.removeAllListeners('data');
      child.stdout?.destroy();
      child.removeAllListeners('exit');
      child.unref();
      if (result instanceof Error) {
        child.kill();
        reject(result);
      } else {
        resolve(result);
      }
    };
    child.once('error', (error) => finish(error));
    child.once('exit', () => finish(new Error('the helper ended before it started')));
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      text += chunk;
      const end = text.indexOf('\n');
      if (end < 0) return;
      try {
        const data = JSON.parse(text.slice(0, end)) as Record<string, unknown>;
        if (data['ok'] !== true) return finish(new Error(String(data['error'] ?? 'the helper failed')));
        const { pid, port, token, wordpress, form } = data as unknown as HelperStarted;
        finish({ pid, port, token, wordpress, form });
      } catch (error) {
        finish(error as Error);
      }
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(JSON.stringify(request));
  });
}

/** What the helper of a pending record says: still waiting, done (or ending), or gone. */
export async function helperState(record: Extract<ApprovalRecord, { state: 'pending' }>): Promise<'pending' | 'ended' | 'gone'> {
  try {
    const response = await fetch(`http://127.0.0.1:${record.port}/status?state=${encodeURIComponent(record.token)}`, { signal: AbortSignal.timeout(3000) });
    if (response.status === 200) return ((await response.json()) as { state?: unknown }).state === 'pending' ? 'pending' : 'ended';
    if (response.status === 410) return 'ended';
  } catch {
    // not listening (any more)
  }
  return isAlive(record.pid) ? 'ended' : 'gone';
}

/** Asks the helper of a pending record to stop waiting. */
export async function closeHelper(record: Extract<ApprovalRecord, { state: 'pending' }>): Promise<void> {
  await fetch(`http://127.0.0.1:${record.port}/close?state=${encodeURIComponent(record.token)}`, { method: 'POST', signal: AbortSignal.timeout(3000) }).catch(() => undefined);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
