import { message } from '../messages/message.js';
import { uploadMedia } from '../wp/upload.js';
import { convertArticle } from './article.js';
import { compareBlocks, findStoredBlocks } from './blocks.js';
import type { BlockDifferences, StoredBlocks } from './blocks.js';
import { WorkflowError } from './errors.js';
import { assertPlanCode, preparePlan } from './plan.js';
import type { PlanOptions, PlanWork, Target } from './plan.js';
import { assertUnmodified, writePost } from './post.js';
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
  const { plan, work } = await preparePlan(target, folder, options);
  if (plan.result === 'edited-in-wordpress') {
    const values = { id: plan.postId ?? 0, at: plan.wordpressEdit?.at ?? '' };
    throw new WorkflowError('edited-in-wordpress', message('plan.edited', values));
  }
  if (plan.result === 'published') {
    const values = { id: plan.postId ?? 0, status: plan.postStatus ?? '' };
    throw new WorkflowError('published', message('plan.published', values));
  }
  assertPlanCode(code, plan.code);

  const { state, post, data } = work;
  if (post && plan.result === 'unchanged') {
    const acceptedWordpressEdit = plan.wordpressEdit !== undefined;
    if (acceptedWordpressEdit) {
      state.recordPost(post);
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
  const written = await writePost(target.client, post?.id, data);
  state.recordPost(written.post);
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

async function uploadImages(target: Target, work: PlanWork): Promise<number[]> {
  const ids: number[] = [];
  for (const image of work.uploads) {
    const { id, url } = await uploadMedia(target.client, image, async (uploaded) => {
      // Saved at once: after a later failure the file is not uploaded again.
      work.state.media.set(image.path, { sha256: image.sha256, ...uploaded });
      await work.state.save();
    });
    ids.push(id);
    if (work.media[image.path]) work.media[image.path] = { id, url, animated: image.animated };
    if (image.path === work.featuredUpload) work.data.featured_media = id;
  }
  return ids;
}
