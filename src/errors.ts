/** Stable identifiers of everything the converter refuses; messages may be translated, codes may not change. */
export type ConvertErrorCode =
  | 'code-without-language'
  | 'code-unclosed'
  | 'container-empty'
  | 'container-item-empty'
  | 'container-h2'
  | 'container-nested'
  | 'container-text-before-item'
  | 'container-unclosed'
  | 'container-unknown'
  | 'container-wrong-item'
  | 'details-without-title'
  | 'heading-level'
  | 'image-inline'
  | 'image-not-uploaded'
  | 'list-orphan-item'
  | 'quote-empty'
  | 'callout-unknown'
  | 'raw-html';

export class ConvertError extends Error {
  override readonly name = 'ConvertError';

  constructor(
    readonly code: ConvertErrorCode,
    /** 1-based line in the Markdown passed to `convert`. */
    readonly line: number,
    message: string,
  ) {
    super(`Line ${line}: ${message}`);
  }
}
