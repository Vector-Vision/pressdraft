import { LocalizedError } from '../messages/message.js';
import type { Message } from '../messages/message.js';

/** Stable identifiers of failures when talking to WordPress; messages may be translated, codes may not change. */
export type WpErrorCode =
  | 'credentials-missing'
  | 'credentials-invalid'
  | 'credentials-other-site'
  | 'url-invalid'
  | 'url-insecure'
  | 'request-invalid'
  | 'network'
  | 'timeout'
  | 'redirect'
  | 'rest-not-found'
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'http'
  | 'response-invalid'
  /** The password store of the operating system failed. */
  | 'secret-store';

export interface WpErrorDetails {
  /** HTTP status, when WordPress (or the server in front of it) answered. */
  status?: number;
  /** `code` and `message` of the WordPress REST error, unchanged. */
  wpCode?: string;
  wpMessage?: string;
  /** Set when an upload went through but a later step failed, so that the file can be reused or deleted. */
  mediaId?: number;
}

/** Any failure of the WordPress client. Never contains the password or the Authorization header. */
export class WpError extends LocalizedError {
  override readonly name = 'WpError';
  readonly status: number | undefined;
  readonly wpCode: string | undefined;
  readonly wpMessage: string | undefined;
  readonly mediaId: number | undefined;

  constructor(
    readonly code: WpErrorCode,
    text: Message,
    details: WpErrorDetails = {},
  ) {
    super(text);
    this.status = details.status;
    this.wpCode = details.wpCode;
    this.wpMessage = details.wpMessage;
    this.mediaId = details.mediaId;
  }
}
