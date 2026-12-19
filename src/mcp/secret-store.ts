import { spawn } from 'node:child_process';
import path from 'node:path';
import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import { siteAddress } from '../wp/credentials.js';
import { WpError } from '../wp/errors.js';

/** A user name and an application password for one site. */
export interface StoredLogin {
  user: string;
  password: string;
}

/**
 * The password store of the operating system. One item per site, named after its address, so that a password is
 * never offered to another site. Items of other programs are never read, changed or deleted.
 */
export interface SecretStore {
  /** The name of the store for the user, e.g. Windows Credential Manager. */
  readonly label: Message;
  read(site: string): Promise<StoredLogin | undefined>;
  write(site: string, login: StoredLogin): Promise<void>;
  /** Whether there was an item to delete. */
  delete(site: string): Promise<boolean>;
}

/** What a command printed; the secret goes in through stdin, never as an argument. */
export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (command: string, args: readonly string[], stdin: string) => Promise<CommandResult>;

/** The name of the item of a site, e.g. `pressdraft:https://blog.example.org`. */
export const itemName = (site: string): string => `pressdraft:${siteAddress(site)}`;

const TIMEOUT_MS = 30_000;

/** Runs a program without a shell; the input goes to stdin, which no other program can see. */
export const runCommand: CommandRunner = (command, args, stdin) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, timeout: TIMEOUT_MS });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', reject);
    child.on('close', (code) =>
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }),
    );
    child.stdin.on('error', () => undefined); // a program that ends early closes its stdin
    child.stdin.end(stdin, 'utf8');
  });

/** The store of this operating system, or undefined where there is none the tool can use. */
export function systemStore(platform: NodeJS.Platform = process.platform, run: CommandRunner = runCommand, env = process.env): SecretStore | undefined {
  if (platform === 'win32') {
    // The full path, so that no other powershell.exe on the PATH gets the password; no guess without it.
    const root = env['SystemRoot'] ?? env['windir'];
    return root ? new WindowsStore(run, path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')) : undefined;
  }
  if (platform === 'darwin') return new MacStore(run);
  if (platform === 'linux') return new LinuxStore(run);
  return undefined;
}

/** Remembers what was read, so that the store is asked once per site and process. */
export function cachedStore(store: SecretStore): SecretStore {
  const cache = new Map<string, Promise<StoredLogin | undefined>>();
  return {
    label: store.label,
    read(site) {
      const key = itemName(site);
      let found = cache.get(key);
      if (!found) {
        found = store.read(site).catch((error: unknown) => {
          cache.delete(key);
          throw error;
        });
        cache.set(key, found);
      }
      return found;
    },
    async write(site, login) {
      cache.delete(itemName(site));
      await store.write(site, login);
    },
    async delete(site) {
      cache.delete(itemName(site));
      return store.delete(site);
    },
  };
}

function storeError(label: Message, result: CommandResult | Error): WpError {
  const detail = result instanceof Error ? result.message : (result.stderr.trim() || `exit code ${String(result.code)}`);
  return new WpError('secret-store', message('store.failed', { store: label, detail: detail.slice(0, 300) }));
}

/** The secret of an item: user and password together, so that one item holds the whole login. */
const secretOf = (login: StoredLogin): string => JSON.stringify({ user: login.user, password: login.password });

function loginOf(secret: string): StoredLogin | undefined {
  try {
    const data: unknown = JSON.parse(secret);
    if (typeof data !== 'object' || data === null) return undefined;
    const { user, password } = data as Record<string, unknown>;
    return typeof user === 'string' && user && typeof password === 'string' && password ? { user, password } : undefined;
  } catch {
    return undefined;
  }
}

// --- Windows: Credential Manager through the Win32 functions CredReadW, CredWriteW and CredDeleteW ---

/**
 * Windows PowerShell 5.1 is part of every Windows. The script reads the request from stdin as Base64 of JSON and
 * answers the same way, so that neither the code page of the console nor the command line ever sees the password.
 * Generic credentials, persisted for this user on this computer only (CRED_PERSIST_LOCAL_MACHINE).
 */
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())) | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class PressdraftCredential {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize; public IntPtr CredentialBlob; public uint Persist;
    public uint AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredReadW(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredWriteW(ref CREDENTIAL credential, uint flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredDeleteW(string target, uint type, uint flags);
  [DllImport("advapi32.dll")]
  private static extern void CredFree(IntPtr buffer);
  private const uint GENERIC = 1;
  private const int NOT_FOUND = 1168;
  public static string Read(string target) {
    IntPtr pointer;
    if (!CredReadW(target, GENERIC, 0, out pointer)) {
      int code = Marshal.GetLastWin32Error();
      if (code == NOT_FOUND) return null;
      throw new Win32Exception(code);
    }
    try {
      CREDENTIAL credential = (CREDENTIAL)Marshal.PtrToStructure(pointer, typeof(CREDENTIAL));
      if (credential.CredentialBlobSize == 0) return "";
      return Marshal.PtrToStringUni(credential.CredentialBlob, (int)credential.CredentialBlobSize / 2);
    } finally {
      CredFree(pointer);
    }
  }
  public static void Write(string target, string user, string secret, string comment) {
    byte[] bytes = System.Text.Encoding.Unicode.GetBytes(secret);
    CREDENTIAL credential = new CREDENTIAL();
    credential.Type = GENERIC; credential.TargetName = target; credential.UserName = user; credential.Comment = comment;
    credential.Persist = 2; credential.CredentialBlobSize = (uint)bytes.Length;
    credential.CredentialBlob = Marshal.AllocHGlobal(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, credential.CredentialBlob, bytes.Length);
      if (!CredWriteW(ref credential, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
    } finally {
      Marshal.Copy(new byte[bytes.Length], 0, credential.CredentialBlob, bytes.Length);
      Marshal.FreeHGlobal(credential.CredentialBlob);
      Array.Clear(bytes, 0, bytes.Length);
    }
  }
  public static bool Delete(string target) {
    if (CredDeleteW(target, GENERIC, 0)) return true;
    int code = Marshal.GetLastWin32Error();
    if (code == NOT_FOUND) return false;
    throw new Win32Exception(code);
  }
}
'@
if (-not $request.target.StartsWith('pressdraft:')) { throw 'Not an item of pressdraft.' }
$answer = @{}
switch ($request.op) {
  'read' { $secret = [PressdraftCredential]::Read($request.target); $answer.found = $null -ne $secret; if ($answer.found) { $answer.secret = $secret } }
  'write' { [PressdraftCredential]::Write($request.target, $request.user, $request.secret, 'pressdraft: WordPress application password'); $answer.found = $true }
  'delete' { $answer.found = [PressdraftCredential]::Delete($request.target) }
}
[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($answer | ConvertTo-Json -Compress))))
`;

class WindowsStore implements SecretStore {
  readonly label = message('store.windows');
  constructor(
    private readonly run: CommandRunner,
    private readonly powershell: string,
  ) {}

  async read(site: string): Promise<StoredLogin | undefined> {
    const answer = await this.#call({ op: 'read', target: itemName(site) });
    return answer['found'] === true && typeof answer['secret'] === 'string' ? loginOf(answer['secret']) : undefined;
  }

  async write(site: string, login: StoredLogin): Promise<void> {
    await this.#call({ op: 'write', target: itemName(site), user: login.user, secret: secretOf(login) });
  }

  async delete(site: string): Promise<boolean> {
    return (await this.#call({ op: 'delete', target: itemName(site) }))['found'] === true;
  }

  async #call(request: Record<string, string>): Promise<Record<string, unknown>> {
    const script = Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64');
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', script];
    const input = Buffer.from(JSON.stringify(request), 'utf8').toString('base64');
    let result: CommandResult;
    try {
      result = await this.run(this.powershell, args, input);
    } catch (error) {
      throw storeError(this.label, error as Error);
    }
    if (result.code !== 0) throw storeError(this.label, result);
    try {
      return JSON.parse(Buffer.from(result.stdout.trim(), 'base64').toString('utf8')) as Record<string, unknown>;
    } catch {
      throw storeError(this.label, result);
    }
  }
}

// --- macOS: the login keychain through /usr/bin/security ---

/**
 * `security -i` reads its commands from stdin, so the password never appears in the list of processes. The secret
 * goes in as hexadecimal (`-X`), which needs no quoting. Service and account are the item name and the site.
 */
class MacStore implements SecretStore {
  readonly label = message('store.macos');
  static readonly TOOL = '/usr/bin/security';
  static readonly NOT_FOUND = 44;

  constructor(private readonly run: CommandRunner) {}

  async read(site: string): Promise<StoredLogin | undefined> {
    const result = await this.#run(['find-generic-password', '-s', itemName(site), '-a', siteAddress(site), '-w'], '');
    if (result.code === MacStore.NOT_FOUND) return undefined;
    if (result.code !== 0) throw storeError(this.label, result);
    const text = result.stdout.replace(/\r?\n$/, '');
    // Data that is not plain text comes out as hexadecimal.
    return loginOf(/^[0-9a-f]+$/i.test(text) && text.length % 2 === 0 ? Buffer.from(text, 'hex').toString('utf8') : text);
  }

  async write(site: string, login: StoredLogin): Promise<void> {
    const hex = Buffer.from(secretOf(login), 'utf8').toString('hex');
    const command = `add-generic-password -U -s ${itemName(site)} -a ${siteAddress(site)} -l ${itemName(site)} -X ${hex}\n`;
    const result = await this.#run(['-i'], command);
    if (result.code !== 0 || /error/i.test(result.stderr)) throw storeError(this.label, result);
  }

  async delete(site: string): Promise<boolean> {
    const result = await this.#run(['delete-generic-password', '-s', itemName(site), '-a', siteAddress(site)], '');
    if (result.code === MacStore.NOT_FOUND) return false;
    if (result.code !== 0) throw storeError(this.label, result);
    return true;
  }

  async #run(args: string[], stdin: string): Promise<CommandResult> {
    if (/\s/.test(args.join('') + itemName('x'))) throw storeError(this.label, new Error('whitespace in a name'));
    try {
      return await this.run(MacStore.TOOL, args, stdin);
    } catch (error) {
      throw storeError(this.label, error as Error);
    }
  }
}

// --- Linux: the Secret Service (GNOME Keyring, KWallet) through secret-tool from libsecret ---

/** `secret-tool store` reads the secret from stdin. The attributes name the program and the site. */
class LinuxStore implements SecretStore {
  readonly label = message('store.linux');

  constructor(private readonly run: CommandRunner) {}

  async read(site: string): Promise<StoredLogin | undefined> {
    const result = await this.#run(['lookup', ...this.#attributes(site)], '');
    if (result.code !== 0) {
      if (result.stdout === '' && result.stderr.trim() === '') return undefined; // nothing found
      throw storeError(this.label, result);
    }
    return loginOf(result.stdout.replace(/\r?\n$/, ''));
  }

  async write(site: string, login: StoredLogin): Promise<void> {
    const result = await this.#run(['store', `--label=${itemName(site)}`, ...this.#attributes(site)], secretOf(login));
    if (result.code !== 0) throw storeError(this.label, result);
  }

  async delete(site: string): Promise<boolean> {
    const found = (await this.read(site)) !== undefined;
    const result = await this.#run(['clear', ...this.#attributes(site)], '');
    if (result.code !== 0 && result.stderr.trim() !== '') throw storeError(this.label, result);
    return found;
  }

  #attributes(site: string): string[] {
    return ['application', 'pressdraft', 'site', siteAddress(site)];
  }

  async #run(args: string[], stdin: string): Promise<CommandResult> {
    try {
      return await this.run('secret-tool', args, stdin);
    } catch (error) {
      throw storeError(this.label, error as Error);
    }
  }
}
