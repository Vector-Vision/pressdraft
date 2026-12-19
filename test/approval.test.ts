import assert from 'node:assert/strict';
import { request } from 'node:http';
import { afterEach, describe, it } from 'node:test';
import { APP_ID, ApprovalReceiver } from '../src/mcp/approval.js';

const SITE = 'https://blog.example.invalid';
const APPROVAL = `${SITE}/wp-admin/authorize-application.php`;
let receiver: ApprovalReceiver;

const start = (lifetimeMs?: number): Promise<ApprovalReceiver> =>
  ApprovalReceiver.start({ site: SITE, approvalUrl: APPROVAL, language: 'en', ...(lifetimeMs && { lifetimeMs }) });

/** What WordPress does after the approval: it sends the browser to success_url with the password added. */
function returnFromWordPress(found: ApprovalReceiver, added: Record<string, string>): Promise<Response> {
  const back = new URL(new URL(found.wordpressLink).searchParams.get('success_url') ?? '');
  for (const [name, value] of Object.entries(added)) back.searchParams.set(name, value);
  return fetch(back);
}

afterEach(() => receiver?.close());

describe('the receiver of an approved password', () => {
  it('builds the approval link with a way back to 127.0.0.1', async () => {
    receiver = await start();
    const link = new URL(receiver.wordpressLink);
    assert.equal(`${link.origin}${link.pathname}`, APPROVAL);
    assert.equal(link.searchParams.get('app_name'), 'pressdraft');
    assert.equal(link.searchParams.get('app_id'), APP_ID);
    const back = new URL(link.searchParams.get('success_url') ?? '');
    assert.equal(back.hostname, '127.0.0.1');
    assert.equal(back.protocol, 'http:');
    assert.match(back.searchParams.get('state') ?? '', /^[\w-]{43}$/);
    assert.equal(link.searchParams.get('reject_url'), `${back.href}&success=false`);
    assert.equal(new URL(receiver.manualLink).searchParams.has('success_url'), false);
  });

  it('takes the password WordPress sends back, once, and removes it from the history', async () => {
    receiver = await start();
    const answer = await returnFromWordPress(receiver, { site_url: `${SITE}/`, user_login: 'writer', password: 'abcd efgh ijkl' });
    assert.equal(answer.status, 200);
    const page = await answer.text();
    assert.match(page, /history\.replaceState/);
    assert.equal(answer.headers.get('cache-control'), 'no-store');
    assert.equal(answer.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(await receiver.wait(1000), 'received');
    assert.deepEqual(receiver.take(), { user: 'writer', password: 'abcd efgh ijkl' });
    assert.equal(receiver.take(), undefined);
    await assert.rejects(returnFromWordPress(receiver, { site_url: SITE, user_login: 'x', password: 'y' })); // closed
  });

  it('refuses a wrong token and a password for another site, and keeps waiting', async () => {
    receiver = await start();
    const wrong = new URL(new URL(receiver.wordpressLink).searchParams.get('success_url') ?? '');
    wrong.searchParams.set('state', 'x'.repeat(43));
    wrong.searchParams.set('site_url', SITE);
    wrong.searchParams.set('user_login', 'writer');
    wrong.searchParams.set('password', 'secret');
    assert.equal((await fetch(wrong)).status, 403);
    const other = await returnFromWordPress(receiver, { site_url: 'https://other.example.invalid', user_login: 'writer', password: 'secret' });
    assert.equal(other.status, 400);
    assert.equal(await receiver.wait(50), 'pending');
    assert.equal(receiver.take(), undefined);
  });

  it('answers only requests addressed to 127.0.0.1 and its port', async () => {
    receiver = await start();
    const { port } = new URL(receiver.formLink);
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const sent = request({ host: '127.0.0.1', port, path: new URL(receiver.formLink).pathname + new URL(receiver.formLink).search, headers: { Host: 'evil.example.invalid' } }, (answer) => {
        answer.resume();
        resolve(answer.statusCode);
      });
      sent.on('error', reject);
      sent.end();
    });
    assert.equal(status, 421);
  });

  it('ends when WordPress reports a rejection', async () => {
    receiver = await start();
    const answer = await returnFromWordPress(receiver, { success: 'false' });
    assert.equal(answer.status, 200);
    assert.equal(await receiver.wait(1000), 'rejected');
    assert.equal(receiver.take(), undefined);
  });

  it('offers a form for a password copied by hand; the token is required', async () => {
    receiver = await start();
    const page = await (await fetch(receiver.formLink)).text();
    assert.match(page, /<form method="post" action="\/form"/);
    assert.ok(page.includes(receiver.manualLink.replaceAll('&', '&#38;')));
    const state = new URL(receiver.formLink).searchParams.get('state') ?? '';
    const send = (body: Record<string, string>): Promise<Response> =>
      fetch(new URL('/form', receiver.formLink), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
    assert.equal((await send({ state: 'wrong', user: 'writer', password: 'secret' })).status, 403);
    assert.equal((await send({ state, user: 'writer', password: '' })).status, 400);
    assert.equal((await send({ state, user: ' writer ', password: ' abcd efgh ' })).status, 200);
    assert.deepEqual(receiver.take(), { user: 'writer', password: 'abcd efgh' });
    await assert.rejects(fetch(receiver.formLink)); // closed after the one password
  });

  it('refuses a form sent from another page', async () => {
    receiver = await start();
    const state = new URL(receiver.formLink).searchParams.get('state') ?? '';
    const answer = await fetch(new URL('/form', receiver.formLink), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://evil.example.invalid' },
      body: new URLSearchParams({ state, user: 'writer', password: 'secret' }),
    });
    assert.equal(answer.status, 403);
    assert.equal(await receiver.wait(10), 'pending');
  });

  it('expires', async () => {
    receiver = await start(50);
    assert.equal(await receiver.wait(2000), 'expired');
    await assert.rejects(fetch(receiver.formLink));
  });

  it('closes after too many wrong attempts', async () => {
    receiver = await start();
    for (let attempt = 0; attempt < 10; attempt += 1) await fetch(`${new URL(receiver.formLink).origin}/?state=wrong`).catch(() => undefined);
    assert.equal(receiver.state, 'expired');
  });
});
