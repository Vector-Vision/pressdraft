import { message } from '../messages/message.js';
import type { WpClient } from './client.js';
import { WpError } from './errors.js';

export interface Upload {
  /** File name on the site: ASCII letters, digits, `.`, `_` and `-`. */
  filename: string;
  data: Uint8Array;
  alt?: string;
  caption?: string;
}

export interface UploadedMedia {
  /** Both exactly as returned by WordPress. */
  id: number;
  url: string;
}

const TYPES: Readonly<Record<string, string>> = {
  webp: 'image/webp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
};
const UPLOAD_TIMEOUT_MS = 120_000;

/** Content type of an image by its file name; refuses names and types WordPress would change or reject. */
export function mediaType(filename: string): string {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(filename)) {
    throw new WpError('request-invalid', message('wp.filename-invalid', { file: filename }));
  }
  const contentType = TYPES[/\.([a-z]+)$/i.exec(filename)?.[1]?.toLowerCase() ?? ''];
  if (!contentType) throw new WpError('request-invalid', message('wp.image-type', { file: filename }));
  return contentType;
}

/**
 * Uploads an image to the media library and sets its alternative text and caption. `onUploaded` runs as soon as
 * the file has its ID, before the texts are set.
 */
export async function uploadMedia(
  client: WpClient,
  upload: Upload,
  onUploaded?: (media: UploadedMedia) => Promise<void>,
): Promise<UploadedMedia> {
  const { filename, alt, caption } = upload;
  const contentType = mediaType(filename);
  const { data, status } = await client.request<{ id?: unknown; source_url?: unknown } | null>('POST', '/wp/v2/media', {
    raw: { data: upload.data, contentType, contentDisposition: `attachment; filename="${filename}"` },
    timeoutMs: UPLOAD_TIMEOUT_MS,
  });
  if (typeof data?.id !== 'number' || typeof data.source_url !== 'string') {
    throw new WpError('response-invalid', message('wp.not-media', { request: 'POST /wp/v2/media' }), { status });
  }
  const media = { id: data.id, url: data.source_url };
  await onUploaded?.(media);

  if (alt || caption) {
    try {
      await client.post(`/wp/v2/media/${media.id}`, { ...(alt ? { alt_text: alt } : {}), ...(caption ? { caption } : {}) });
    } catch (error) {
      if (!(error instanceof WpError)) throw error;
      const text = message('wp.upload-texts', { file: filename, id: media.id, reason: error.text });
      throw new WpError(error.code, text, {
        mediaId: media.id,
        ...(error.status === undefined ? {} : { status: error.status }),
        ...(error.wpCode === undefined ? {} : { wpCode: error.wpCode }),
        ...(error.wpMessage === undefined ? {} : { wpMessage: error.wpMessage }),
      });
    }
  }
  return media;
}
