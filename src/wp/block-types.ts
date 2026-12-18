import { USED_BLOCKS } from '../block-support.js';
import type { BlockName, BlockState, TableLayout } from '../block-support.js';
import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import type { WpClient } from './client.js';
import { WpError } from './errors.js';

export interface DetectedBlocks {
  blocks: Record<BlockName, BlockState>;
  defaultTableLayout: TableLayout;
  /** Why the blocks are unknown. */
  reason: Message | undefined;
}

interface BlockType {
  name?: unknown;
  attributes?: { hasFixedLayout?: { default?: unknown } } | null;
}

/** Failures of the endpoint alone; anything else, e.g. no connection, says nothing about the blocks and is thrown. */
const UNREADABLE = new Set(['unauthorized', 'forbidden', 'not-found', 'http', 'response-invalid']);

/**
 * Asks the site which blocks it has. When it does not tell, every block is `unknown`: the version of WordPress is no
 * substitute, because a site can remove blocks and a plugin can add them.
 */
export async function detectBlocks(client: WpClient): Promise<DetectedBlocks> {
  const all = (state: (name: BlockName) => BlockState): Record<BlockName, BlockState> =>
    Object.fromEntries(USED_BLOCKS.map((name) => [name, state(name)])) as Record<BlockName, BlockState>;
  const unknown = { blocks: all(() => 'unknown'), defaultTableLayout: 'unknown' } as const;
  let types: BlockType[];
  try {
    const { data } = await client.get<BlockType[] | null>('/wp/v2/block-types', { _fields: 'name,attributes.hasFixedLayout' });
    types = Array.isArray(data) ? data : [];
  } catch (error) {
    if (!(error instanceof WpError && UNREADABLE.has(error.code))) throw error;
    return { ...unknown, reason: error.text };
  }
  const names = new Set(types.map(({ name }) => name));
  // Every editor has paragraphs. A list without them is cut short, and what it lacks may exist.
  if (!names.has('core/paragraph')) return { ...unknown, reason: message('blocks.odd') };
  const table = types.find(({ name }) => name === 'core/table');
  return {
    blocks: all((name) => (names.has(name) ? 'available' : 'missing')),
    defaultTableLayout: table?.attributes?.hasFixedLayout?.default === true ? 'fixed' : 'auto',
    reason: undefined,
  };
}
