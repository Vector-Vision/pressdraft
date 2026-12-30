import { message } from '../messages/message.js';
import { WpError } from './errors.js';

export type Environment = Readonly<Record<string, string | undefined>>;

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
      throw new WpError('credentials-invalid', message('credentials.user-invalid'));
    }
    if (!password) throw new WpError('credentials-invalid', message('credentials.password-empty'));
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
    throw new WpError('credentials-invalid', message('credentials.target-invalid', { target }));
  }
  const prefix = `PRESSDRAFT_${target.toUpperCase().replaceAll('-', '_')}`;
  return { user: `${prefix}_USER`, password: `${prefix}_PASSWORD` };
}

/** Name of the optional variable with the slug of the author of new posts; it wins over the profile. */
export const authorVariable = (target: string): string => credentialVariables(target).user.replace(/USER$/, 'AUTHOR');

/** Whether two addresses name the same site, in any notation of it. */
export const sameSite = (first: string, second: string): boolean => siteAddress(first) === siteAddress(second);

/** Name of the optional variable with the address the password of a target belongs to. */
export const siteVariable = (target: string): string => credentialVariables(target).user.replace(/USER$/, 'SITE');

/**
 * Refuses to use the password of a target for another site than the one named in `PRESSDRAFT_<TARGET>_SITE`. The
 * address of a target is in a file of the project, and whoever wrote that file must not get the password.
 * Without the variable nothing is checked, unless `required`.
 */
export function assertCredentialSite(target: string, url: string, env: Environment = process.env, required = false): void {
  const variable = siteVariable(target);
  const site = env[variable]?.trim();
  if (!site) {
    if (required) throw new WpError('credentials-other-site', message('credentials.site-missing', { target, url, variable }));
  } else if (siteAddress(site) !== siteAddress(url)) {
    throw new WpError('credentials-other-site', message('credentials.site-differs', { target, site, url }));
  }
}

/** One notation of the address of a site: scheme, host and path, without a trailing slash. */
export function siteAddress(text: string): string {
  const full = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  if (!URL.canParse(full)) return text;
  const { protocol, host, pathname } = new URL(full);
  return `${protocol}//${host}${pathname.replace(/\/+$/, '')}`;
}

/** Reads the credentials of a target from the environment, the only supported source. */
export function credentialsFromEnv(
  target: string,
  env: Environment = process.env,
): Credentials {
  const names = credentialVariables(target);
  const user = env[names.user]?.trim();
  const password = env[names.password]?.trim();
  if (!user && !password) {
    const variables = message('text.and', { first: names.user, second: names.password });
    throw new WpError('credentials-missing', message('credentials.missing', { target, variables }));
  }
  // Half a login: naming the missing variable alone does not tell a user of the plugin settings what happened.
  if (!user) throw new WpError('credentials-missing', message('credentials.half-password', { target, variable: names.user }));
  if (!password) throw new WpError('credentials-missing', message('credentials.half-user', { target, variable: names.password, user }));
  return new Credentials(user, password);
}
