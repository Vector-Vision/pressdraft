import { WpError } from './errors.js';

/**
 * User name and application password. The password is a private field: printing, inspecting or
 * serializing the object does not reveal it.
 */
export class Credentials {
  readonly #password: string;

  constructor(
    readonly user: string,
    password: string,
  ) {
    if (!user || user.includes(':')) {
      throw new WpError('credentials-invalid', 'The user name must not be empty or contain a colon.');
    }
    if (!password) throw new WpError('credentials-invalid', 'The application password must not be empty.');
    this.#password = password;
  }

  /** Value of the Authorization header (HTTP Basic). */
  authorization(): string {
    return `Basic ${this.#encoded()}`;
  }

  /** Replaces the password in any form the client uses, in case a server echoes it. */
  redact(text: string): string {
    return [this.#encoded(), this.#password, this.#password.replaceAll(' ', '')]
      .filter(Boolean)
      .reduce((result, secret) => result.replaceAll(secret, '[redacted]'), text);
  }

  #encoded(): string {
    return Buffer.from(`${this.user}:${this.#password}`, 'utf8').toString('base64');
  }
}

/** Names of the environment variables that hold the credentials of a target, e.g. `my-blog` → `PRESSDRAFT_MY_BLOG_…`. */
export function credentialVariables(target: string): { user: string; password: string } {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?$/.test(target)) {
    throw new WpError('credentials-invalid', `Invalid target name "${target}"; use letters, digits, - and _.`);
  }
  const prefix = `PRESSDRAFT_${target.toUpperCase().replaceAll('-', '_')}`;
  return { user: `${prefix}_USER`, password: `${prefix}_PASSWORD` };
}

/** Reads the credentials of a target from the environment, the only supported source. */
export function credentialsFromEnv(
  target: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Credentials {
  const names = credentialVariables(target);
  const user = env[names.user]?.trim();
  const password = env[names.password]?.trim();
  if (!user || !password) {
    const missing = [user ? '' : names.user, password ? '' : names.password].filter(Boolean).join(' and ');
    throw new WpError(
      'credentials-missing',
      `No credentials for the target "${target}": set ${missing}. ` +
        'Use an application password (WordPress: Users > Profile > Application Passwords), not the login password.',
    );
  }
  return new Credentials(user, password);
}
