import { LocalizedError } from '../messages/message.js';
import type { Message } from '../messages/message.js';

/** Stable identifiers of everything the article workflow refuses; messages may be translated, codes may not change. */
export type WorkflowErrorCode =
  | 'article-invalid'
  | 'article-missing'
  | 'state-invalid'
  | 'rules-invalid'
  | 'profile-missing'
  | 'project-unknown'
  | 'project-not-set'
  | 'project-invalid'
  | 'project-mismatch'
  | 'profile-invalid'
  | 'target-unknown'
  | 'setup-invalid'
  | 'arguments-invalid'
  | 'role-insufficient'
  | 'status-not-draft'
  | 'category-missing'
  | 'tag-missing'
  | 'term-ambiguous'
  | 'author-missing'
  | 'post-missing'
  | 'post-trashed'
  | 'slug-taken'
  | 'upload-running'
  | 'upload-interrupted'
  | 'content-invalid'
  | 'plan-code-missing'
  | 'plan-code-invalid'
  | 'time-short'
  | 'plan-changed'
  | 'edited-in-wordpress'
  | 'published'
  | 'block-request-invalid'
  | 'block-not-found'
  | 'block-ambiguous'
  | 'image-invalid'
  | 'file-invalid'
  | 'file-changed';

export class WorkflowError extends LocalizedError {
  override readonly name = 'WorkflowError';

  constructor(
    readonly code: WorkflowErrorCode,
    text: Message,
  ) {
    super(text);
  }
}
