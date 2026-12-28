import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cachedStore, itemName, systemStore } from '../src/mcp/secret-store.js';
import type { CommandResult, CommandRunner, SecretStore } from '../src/mcp/secret-store.js';

const SITE = 'https://blog.example.invalid/';
const LOGIN = { user: 'writer-žluťoučký', password: 'abcd EFGH 1234 "quoted" \\ & $x' };

interface Call {
  command: string;
  args: readonly string[];
  stdin: string;
}

/** A runner that records the calls and answers from a list. */
function recorder(answers: Partial<CommandResult>[]): { calls: Call[]; run: CommandRunner } {
  const calls: Call[] = [];
  const run: CommandRunner = (command, args, stdin) => {
    calls.push({ command, args, stdin });
    const answer = answers.shift() ?? {};
    return Promise.resolve({ code: 0, stdout: '', stderr: '', ...answer });
  };
  return { calls, run };
}

/** The password must never be an argument: anybody can see the arguments in the list of processes. */
function assertNoSecretInArguments(calls: Call[]): void {
  for (const { args } of calls) {
    const line = args.join(' ');
    assert.ok(!line.includes(LOGIN.password) && !line.includes('EFGH'), `secret in ${line}`);
  }
}

const windowsAnswer = (answer: object): Partial<CommandResult> => ({ stdout: Buffer.from(JSON.stringify(answer)).toString('base64') });
const decode = (stdin: string): Record<string, string> => JSON.parse(Buffer.from(stdin, 'base64').toString('utf8')) as Record<string, string>;

describe('the password store of the system', () => {
  it('names the item after the site, in one notation', () => {
    assert.equal(itemName(SITE), 'pressdraft:https://blog.example.invalid');
    assert.equal(itemName('blog.example.invalid'), 'pressdraft:https://blog.example.invalid');
  });

  it('Windows: the full path of PowerShell, a fixed script, the request in stdin', async () => {
    const secret = JSON.stringify(LOGIN);
    const { calls, run } = recorder([windowsAnswer({ found: true }), windowsAnswer({ found: true, secret }), windowsAnswer({ found: false })]);
    const store = systemStore('win32', run, { SystemRoot: 'WINROOT' }) as SecretStore;
    await store.write(SITE, LOGIN);
    assert.deepEqual(await store.read(SITE), LOGIN);
    assert.equal(await store.delete(SITE), false);
    assert.equal(calls[0]?.command, 'WINROOT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.deepEqual(decode(calls[0]?.stdin ?? ''), { op: 'write', target: 'pressdraft:https://blog.example.invalid', user: LOGIN.user, secret });
    assert.deepEqual(decode(calls[2]?.stdin ?? ''), { op: 'delete', target: 'pressdraft:https://blog.example.invalid' });
    const script = Buffer.from(calls[0]?.args.at(-1) ?? '', 'base64').toString('utf16le');
    assert.match(script, /CredWriteW/);
    assert.match(script, /StartsWith\('pressdraft:'\)/);
    assertNoSecretInArguments(calls);
  });

  it('Windows: a failure is reported, without the password', async () => {
    const { run } = recorder([{ code: 1, stderr: 'Add-Type: blocked' }]);
    const store = systemStore('win32', run, { windir: 'WINROOT' }) as SecretStore;
    await assert.rejects(store.write(SITE, LOGIN), (error: Error) => {
      assert.match(error.message, /Windows Credential Manager.*blocked/);
      assert.doesNotMatch(error.message, /EFGH/);
      return true;
    });
  });

  it('macOS: the command goes in through stdin to security -i, the secret as hexadecimal', async () => {
    const hex = Buffer.from(JSON.stringify(LOGIN)).toString('hex');
    const { calls, run } = recorder([{}, { stdout: `${hex}\n` }, { code: 44 }, {}]);
    const store = systemStore('darwin', run) as SecretStore;
    await store.write(SITE, LOGIN);
    assert.deepEqual(await store.read(SITE), LOGIN);
    assert.equal(await store.read('https://other.example.invalid'), undefined);
    assert.equal(await store.delete(SITE), true);
    assert.deepEqual(calls[0]?.args, ['-i']);
    assert.equal(calls[0]?.command, '/usr/bin/security');
    assert.equal(
      calls[0]?.stdin,
      `add-generic-password -U -s pressdraft:https://blog.example.invalid -a https://blog.example.invalid -l pressdraft:https://blog.example.invalid -X ${hex}\n`,
    );
    assert.deepEqual(calls[1]?.args, ['find-generic-password', '-s', 'pressdraft:https://blog.example.invalid', '-a', 'https://blog.example.invalid', '-w']);
    assertNoSecretInArguments(calls);
  });

  it('macOS: a plain text answer is read as it is', async () => {
    const { run } = recorder([{ stdout: `${JSON.stringify({ user: 'a', password: 'b' })}\n` }]);
    assert.deepEqual(await (systemStore('darwin', run) as SecretStore).read(SITE), { user: 'a', password: 'b' });
  });

  it('Linux: secret-tool reads the secret from stdin; nothing found is not an error', async () => {
    const { calls, run } = recorder([{}, { stdout: JSON.stringify(LOGIN) }, { code: 1 }, { code: 1 }, { code: 1 }]);
    const store = systemStore('linux', run) as SecretStore;
    await store.write(SITE, LOGIN);
    assert.deepEqual(await store.read(SITE), LOGIN);
    assert.equal(await store.read(SITE), undefined);
    assert.equal(await store.delete(SITE), false);
    assert.deepEqual(calls[0]?.args, ['store', '--label=pressdraft:https://blog.example.invalid', 'application', 'pressdraft', 'site', 'https://blog.example.invalid']);
    assert.equal(calls[0]?.stdin, JSON.stringify(LOGIN));
    assertNoSecretInArguments(calls);
  });

  it('Linux: a missing Secret Service is reported', async () => {
    const { run } = recorder([{ code: 1, stderr: 'secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY' }]);
    await assert.rejects((systemStore('linux', run) as SecretStore).read(SITE), /Secret Service.*D-Bus/);
  });

  it('keeps an approval in progress in an item of its own, which a lookup of the login never finds', async () => {
    const text = JSON.stringify({ v: 1, state: 'received', user: 'u', password: 'EFGH' });
    const windows = recorder([windowsAnswer({ found: true }), windowsAnswer({ found: true, secret: text })]);
    const onWindows = (systemStore('win32', windows.run, { SystemRoot: 'W' }) as SecretStore).approvals;
    await onWindows?.write(SITE, text);
    assert.equal(await onWindows?.read(SITE), text);
    assert.equal(decode(windows.calls[0]?.stdin ?? '')['target'], 'pressdraft:approval:https://blog.example.invalid');
    const mac = recorder([{}]);
    await (systemStore('darwin', mac.run) as SecretStore).approvals?.write(SITE, text);
    assert.match(mac.calls[0]?.stdin ?? '', /^add-generic-password -U -s pressdraft:approval:https:\/\/blog\.example\.invalid -a https:\/\/blog\.example\.invalid /);
    const linux = recorder([{}]);
    await (systemStore('linux', linux.run) as SecretStore).approvals?.write(SITE, text);
    assert.deepEqual(linux.calls[0]?.args.slice(2), ['application', 'pressdraft-approval', 'site', 'https://blog.example.invalid']);
    for (const calls of [windows.calls, mac.calls, linux.calls]) assert.ok(calls.every(({ args }) => !args.join(' ').includes('EFGH')));
    assert.ok(cachedStore(systemStore('win32', windows.run, { SystemRoot: 'W' }) as SecretStore).approvals);
  });

  it('a damaged item counts as none', async () => {
    const { run } = recorder([{ stdout: 'not json' }]);
    assert.equal(await (systemStore('linux', run) as SecretStore).read(SITE), undefined);
  });

  it('asks the store once per site, again after a change', async () => {
    const { calls, run } = recorder([{ stdout: JSON.stringify(LOGIN) }, {}, { stdout: JSON.stringify(LOGIN) }]);
    const store = cachedStore(systemStore('linux', run) as SecretStore);
    await store.read(SITE);
    await store.read('https://blog.example.invalid');
    assert.equal(calls.length, 1);
    await store.write(SITE, LOGIN);
    await store.read(SITE);
    assert.equal(calls.length, 3);
  });

  it('there is none on other systems, nor on Windows without its folder', () => {
    assert.equal(systemStore('aix', recorder([]).run), undefined);
    assert.equal(systemStore('win32', recorder([]).run, {}), undefined);
  });
});
