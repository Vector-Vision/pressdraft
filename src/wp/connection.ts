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
  };
  restPath: RestPath;
  /** From the generator tag of the home page; many sites hide it. */
  wordpressVersion: string | undefined;
}

interface Me {
  id: number;
  name: string;
  slug: string;
  roles?: string[];
  capabilities?: Record<string, boolean>;
}

/**
 * Checks that the credentials work and tells who is signed in. Changes nothing. The `edit` context
 * requires a valid sign-in, so success proves that the Authorization header reached WordPress.
 */
export async function whoami(client: WpClient): Promise<Connection> {
  const { data: me, status } = await client.get<Me | null>('/wp/v2/users/me', {
    context: 'edit',
    _fields: 'id,name,slug,roles,capabilities',
  });
  if (typeof me?.id !== 'number') {
    throw new WpError('response-invalid', 'GET /wp/v2/users/me: the answer does not describe a user.', { status });
  }
  const has = (capability: string): boolean => me.capabilities?.[capability] === true;
  return {
    user: { id: me.id, name: decodeEntities(me.name), slug: me.slug, roles: me.roles ?? [] },
    can: {
      createPosts: has('edit_posts'),
      uploadMedia: has('upload_files'),
      publishPosts: has('publish_posts'),
      editOthersPosts: has('edit_others_posts'),
      manageCategories: has('manage_categories'),
    },
    restPath: await client.restPath(),
    wordpressVersion: await wordpressVersion(client),
  };
}

async function wordpressVersion(client: WpClient): Promise<string | undefined> {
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
