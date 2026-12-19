import { message } from '../messages/message.js';
import type { RestPath, WpClient } from './client.js';
import { WpError } from './errors.js';
import { decodeEntities } from './html.js';

export interface Connection {
  user: { id: number; name: string; slug: string; roles: string[] };
  /** What the role of the user allows. */
  can: {
    createPosts: boolean;
    uploadMedia: boolean;
    publishPosts: boolean;
    editOthersPosts: boolean;
    manageCategories: boolean;
    /** Without it WordPress filters the HTML of posts; this is so for authors, and on multisite for editors too. */
    unfilteredHtml: boolean;
  };
  restPath: RestPath;
  /** From the generator tag of the home page; many sites hide it. */
  wordpressVersion: string | undefined;
}

/** The signed-in user. Capabilities are the rights of the role, e.g. `edit_others_posts`. */
export interface CurrentUser {
  id: number;
  name: string;
  slug: string;
  roles?: string[];
  capabilities?: Record<string, boolean>;
}

/** Reads the signed-in user; fails when the credentials do not work. */
export async function currentUser(client: WpClient): Promise<CurrentUser> {
  const { data: me, status } = await client.get<CurrentUser | null>('/wp/v2/users/me', {
    context: 'edit',
    _fields: 'id,name,slug,roles,capabilities',
  });
  if (typeof me?.id !== 'number') {
    throw new WpError('response-invalid', message('wp.not-user', { request: 'GET /wp/v2/users/me' }), { status });
  }
  return me;
}

/**
 * Checks that the credentials work and tells who is signed in. Changes nothing. The `edit` context
 * requires a valid sign-in, so success proves that the Authorization header reached WordPress.
 */
export async function whoami(client: WpClient): Promise<Connection> {
  const me = await currentUser(client);
  const has = (capability: string): boolean => me.capabilities?.[capability] === true;
  return {
    user: { id: me.id, name: decodeEntities(me.name), slug: me.slug, roles: me.roles ?? [] },
    can: {
      createPosts: has('edit_posts'),
      uploadMedia: has('upload_files'),
      publishPosts: has('publish_posts'),
      editOthersPosts: has('edit_others_posts'),
      manageCategories: has('manage_categories'),
      unfilteredHtml: has('unfiltered_html'),
    },
    restPath: await client.restPath(),
    wordpressVersion: await wordpressVersion(client),
  };
}

/** The version of WordPress from the generator tag of the home page; undefined where the site hides it. */
export async function wordpressVersion(client: WpClient): Promise<string | undefined> {
  try {
    const tag = /<meta\s[^>]*name=["']generator["'][^>]*>/gi;
    for (const [meta] of (await client.getPage()).matchAll(tag)) {
      const version = /content=["']WordPress (\d[\w.-]*)/i.exec(meta)?.[1];
      if (version) return version;
    }
  } catch (error) {
    if (!(error instanceof WpError)) throw error;
    // only a nice-to-have: the sign-in has been verified already
  }
  return undefined;
}
