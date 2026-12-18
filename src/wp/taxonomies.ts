import type { WpClient } from './client.js';
import { decodeEntities } from './html.js';

export interface Term {
  id: number;
  name: string;
  slug: string;
  /** Number of published posts. */
  count: number;
}

export interface Category extends Term {
  /** ID of the parent category, 0 at the top level. */
  parent: number;
}

export interface Author {
  id: number;
  name: string;
  slug: string;
}

const decoded = <T extends { name: string }>(item: T): T => ({ ...item, name: decodeEntities(item.name) });

// Sorting by ID keeps the pages stable while they are being read.
const BY_ID = { orderby: 'id', order: 'asc' } as const;

export async function listCategories(client: WpClient): Promise<Category[]> {
  const items = await client.getAll<Category>('/wp/v2/categories', { ...BY_ID, _fields: 'id,name,slug,count,parent' });
  return items.map(decoded);
}

export async function listTags(client: WpClient): Promise<Term[]> {
  const items = await client.getAll<Term>('/wp/v2/tags', { ...BY_ID, _fields: 'id,name,slug,count' });
  return items.map(decoded);
}

/**
 * Users who may write posts. Without `who`, WordPress hides those who have no published post yet from
 * everybody without the right to list users.
 */
export async function listAuthors(client: WpClient): Promise<Author[]> {
  const items = await client.getAll<Author>('/wp/v2/users', { ...BY_ID, who: 'authors', _fields: 'id,name,slug' });
  return items.map(decoded);
}
