/** Stable identifiers of everything the article workflow refuses; messages may be translated, codes may not change. */
export type WorkflowErrorCode =
  | 'article-invalid'
  | 'state-invalid'
  | 'status-not-draft'
  | 'category-missing'
  | 'tag-missing'
  | 'term-ambiguous'
  | 'author-missing'
  | 'post-missing'
  | 'post-trashed'
  | 'slug-taken'
  | 'content-invalid'
  | 'plan-code-missing'
  | 'plan-changed'
  | 'edited-in-wordpress'
  | 'published'
  | 'block-request-invalid'
  | 'block-not-found'
  | 'block-ambiguous';

export class WorkflowError extends Error {
  override readonly name = 'WorkflowError';

  constructor(
    readonly code: WorkflowErrorCode,
    message: string,
  ) {
    super(message);
  }
}
