/** Every block the converter may write. */
export const USED_BLOCKS = [
  'core/paragraph',
  'core/heading',
  'core/list',
  'core/list-item',
  'core/code',
  'core/image',
  'core/table',
  'core/quote',
  'core/group',
  'core/separator',
  'core/details',
  'core/accordion',
  'core/accordion-item',
  'core/accordion-heading',
  'core/accordion-panel',
  'core/tabs',
  'core/tab-list',
  'core/tab-panels',
  'core/tab-panel',
] as const;

export type BlockName = (typeof USED_BLOCKS)[number];
export type BlockState = 'available' | 'missing' | 'unknown';

/** What a site can show. A block that is not listed counts as `unknown`. */
export type BlockSupport = Readonly<Partial<Record<BlockName, BlockState>>>;

/** What a table block without settings means: newer versions of WordPress take it for one with columns of equal width. */
export type TableLayout = 'fixed' | 'auto' | 'unknown';

export type ContainerKind = 'details' | 'tabs' | 'accordion';

/** How a container is written; `headings` is a group with a heading for every item and needs no newer block. */
export type Rendering = ContainerKind | 'headings';

const PARTS: Readonly<Record<ContainerKind, readonly BlockName[]>> = {
  details: ['core/details'],
  accordion: ['core/accordion', 'core/accordion-item', 'core/accordion-heading', 'core/accordion-panel'],
  tabs: ['core/tabs', 'core/tab-list', 'core/tab-panels', 'core/tab-panel'],
};

const CHOICES: Readonly<Record<ContainerKind, readonly ContainerKind[]>> = {
  details: ['details'],
  accordion: ['accordion', 'details'],
  tabs: ['tabs'],
};

/** Picks the first rendering whose blocks are all known to exist. Without `support`, everything is taken as available. */
export function chooseRendering(kind: ContainerKind, support: BlockSupport | undefined): Rendering {
  if (!support) return kind;
  return CHOICES[kind].find((choice) => PARTS[choice].every((name) => support[name] === 'available')) ?? 'headings';
}

/** Whether a replacement was chosen because a block is surely missing, or only because nothing is known. */
export function isMissing(kind: ContainerKind, support: BlockSupport): boolean {
  return PARTS[kind].some((name) => support[name] === 'missing');
}
