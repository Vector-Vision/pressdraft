import { message } from '../messages/message.js';
import { WpError } from '../wp/errors.js';
import { uploadMedia } from '../wp/upload.js';
import { convertArticle } from './article.js';
import { compareBlocks, findStoredBlocks } from './blocks.js';
import type { BlockDifferences, StoredBlocks } from './blocks.js';
import { WorkflowError } from './errors.js';
import { approvedCode, assertPlanCode, preparePlan } from './plan.js';
import type { PlanOptions, PlanWork, Target } from './plan.js';
import { assertUnmodified, writePost, sentFingerprint } from './post.js';
import type { WrittenPost } from './post.js';

export interface UploadResult extends WrittenPost {
  target: string;
  result: 'created' | 'updated' | 'unchanged';
  /** Media IDs of the images uploaded now. */
  uploadedMedia: number[];
  /** True when only the time of an edit made in WordPress was recorded, because the article contains it. */
  acceptedWordpressEdit: boolean;
  /** Blocks that WordPress stored differently, because it filters the HTML of the account or a plugin changes it. */
  storedDifferently: BlockDifferences;
}

const NO_DIFFERENCES: BlockDifferences = { items: [], omitted: 0 };

/**
 * Uploads the article as a draft, when the plan is still the one whose `code` a person approved. The options must be
 * those of the plan. The plan is made again first; when anything differs, nothing is written.
 */
export async function uploadDraft(
  target: Target,
  folder: string,
  code: string,
  options: PlanOptions = {},
): Promise<UploadResult> {
  // A code of the wrong form is refused before the site is asked; a missing one after the plan, which says more.
  const approved = code.trim() === '' ? '' : approvedCode(code);
  const { plan, work } = await preparePlan(target, folder, options);
  if (plan.result === 'edited-in-wordpress') {
    const values = { id: plan.postId ?? 0, at: plan.wordpressEdit?.at ?? '' };
    throw new WorkflowError('edited-in-wordpress', message('plan.edited', values));
  }
  if (plan.result === 'published') {
    const values = { id: plan.postId ?? 0, status: plan.postStatus ?? '' };
    throw new WorkflowError('published', message('plan.published', values));
  }
  assertPlanCode(approved, plan.code);
  if (options.writeBy !== undefined && Date.now() > options.writeBy) throw new WorkflowError('time-short', message('plan.time-short'));

  const { state, post, data } = work;
  // What an interrupted upload made is recorded first, as if its answer had come.
  await recordTakenMedia(target, work);
  if (post && plan.result === 'unchanged') {
    const acceptedWordpressEdit = plan.wordpressEdit !== undefined;
    if (acceptedWordpressEdit || work.adopted) {
      state.recordPost(post);
      state.removePending({ kind: 'post' });
      state.wordpressEdit = undefined;
      await state.save();
    }
    const { id, status, link, modified } = post;
    return {
      target: target.name,
      result: 'unchanged',
      id,
      status,
      link,
      modified,
      uploadedMedia: [],
      acceptedWordpressEdit,
      storedDifferently: NO_DIFFERENCES,
    };
  }

  const uploadedMedia = await uploadImages(target, work);
  if (uploadedMedia.length > 0) data.content = convertArticle(work.article, work.media, target.convert);
  data.tags = [...work.tagIds];
  for (const name of work.newTags) {
    data.tags.push((await target.client.post<{ id: number }>('/wp/v2/tags', { name }, { _fields: 'id' })).data.id);
  }

  // Uploading images can take minutes; do not overwrite what somebody wrote in the meantime.
  if (post) await assertUnmodified(target.client, post);
  const { content = '' } = data;
  // Recorded before it is sent: if the answer never comes, the next plan looks for the draft by its slug.
  if (!post) {
    state.addPending({ kind: 'post', slug: data.slug ?? '', sent: sentFingerprint(data) });
    await state.save();
  }
  let written: Awaited<ReturnType<typeof writePost>>;
  try {
    written = await writePost(target.client, post?.id, data);
  } catch (error) {
    if (!post) await settle(state, { kind: 'post' }, error);
    throw error;
  }
  state.recordPost(written.post);
  state.removePending({ kind: 'post' });
  state.recordUpload();
  const stored = compareStored(content, written.content);
  state.storedBlocks = stored.blocks;
  state.wordpressEdit = undefined; // an edit gets here only with `overwrite`
  await state.save();
  return {
    target: target.name,
    result: post ? 'updated' : 'created',
    ...written.post,
    uploadedMedia,
    acceptedWordpressEdit: false,
    storedDifferently: stored.differences,
  };
}

/** What WordPress made of the content. Never fails: the post has been written by now. */
export function compareStored(sent: string, stored: string): { blocks: StoredBlocks; differences: BlockDifferences } {
  try {
    return { blocks: findStoredBlocks(sent, stored), differences: compareBlocks(stored, sent) };
  } catch (error) {
    if (!(error instanceof WorkflowError)) throw error;
    return { blocks: new Map(), differences: { items: [], omitted: 1 } }; // not even the block marks survived
  }
}

/**
 * What a failed write leaves: WordPress refused it (4xx) and made nothing; it answered with an error of the server
 * and may have made it first; or no answer came and it may still be writing.
 */
function afterFailure(error: unknown): 'nothing' | 'answered' | 'unknown' {
  if (!(error instanceof WpError) || error.status === undefined) return 'unknown';
  return error.status >= 400 && error.status < 500 && error.mediaId === undefined ? 'nothing' : 'answered';
}

async function settle(state: PlanWork['state'], write: { kind: 'post' | 'media'; path?: string }, error: unknown): Promise<void> {
  const left = afterFailure(error);
  if (left === 'unknown') return;
  if (left === 'nothing') state.removePending(write);
  else state.settlePending(write);
  await state.save();
}

/** Images an interrupted upload made: recorded with their texts, which that upload may not have set. */
async function recordTakenMedia(target: Target, work: PlanWork): Promise<void> {
  if (work.takenMedia.size === 0) return;
  const images = [...work.article.images, ...(work.article.featuredImage.kind === 'file' ? [work.article.featuredImage.image] : [])];
  for (const [file, media] of work.takenMedia) {
    const image = images.find((item) => item.path === file);
    if (!image) continue;
    // Only texts WordPress does not have yet: one somebody wrote in the media library is kept (the plan warns).
    const texts = { ...(image.alt && !media.alt ? { alt_text: image.alt } : {}), ...(image.caption && !media.caption ? { caption: image.caption } : {}) };
    if (Object.keys(texts).length > 0) await target.client.post(`/wp/v2/media/${media.id}`, texts);
    work.state.media.set(file, { sha256: image.sha256, id: media.id, url: media.url });
    work.state.removePending({ kind: 'media', path: file });
    await work.state.save();
  }
}

async function uploadImages(target: Target, work: PlanWork): Promise<number[]> {
  const ids: number[] = [];
  for (const image of work.uploads) {
    // Recorded before it is sent: if the answer never comes, the next plan looks for the image by its name.
    work.state.addPending({ kind: 'media', path: image.path, filename: image.filename });
    await work.state.save();
    const { id, url } = await uploadMedia(target.client, image, async (uploaded) => {
      // Saved at once: after a later failure the file is not uploaded again.
      work.state.media.set(image.path, { sha256: image.sha256, ...uploaded });
      work.state.removePending({ kind: 'media', path: image.path });
      await work.state.save();
    }).catch(async (error: unknown) => {
      // An error of the texts comes after the image was recorded; its write is not pending any more.
      if (!(error instanceof WpError && error.mediaId !== undefined)) await settle(work.state, { kind: 'media', path: image.path }, error);
      throw error;
    });
    ids.push(id);
    if (work.media[image.path]) work.media[image.path] = { id, url, animated: image.animated };
    if (image.path === work.featuredUpload) work.data.featured_media = id;
  }
  return ids;
}
