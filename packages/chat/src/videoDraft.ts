import type { ImageFileInput, VideoFileInput, VideoFrameType, VideoRequest } from '@streaik/gateway';
import { httpLink } from './chatAttachments.ts';
import type { DraftAttachment } from './chatAttachments.ts';

export type VideoDraft = { prompt: string; attachments: DraftAttachment[] };
export type VideoFrameFiles = Partial<Record<VideoFrameType, ImageFileInput>>;
const videoFrameTypes = ['first_frame', 'last_frame'] as const;
export const videoAttachmentAccept = 'image/*,video/*,audio/*';

export function isVideoInputMedia(mediaType: string) {
  return /^(image|video|audio)\/[\w.+-]+$/i.test(mediaType);
}

export function videoMediaBytes(attachments: readonly DraftAttachment[], frames: VideoFrameFiles) {
  return attachments.reduce((sum, attachment) => sum + ('file' in attachment ? attachment.file.size : 0), 0)
    + videoFrameTypes.reduce((sum, frameType) => sum + (frames[frameType]?.file.size ?? 0), 0);
}

async function videoFile(attachment: ImageFileInput | { url: string }): Promise<VideoFileInput> {
  if ('url' in attachment) {
    const url = httpLink(attachment.url);
    if (!url) throw new Error('Enter an HTTP or HTTPS URL without credentials.');
    return { type: 'url', url: url.href };
  }
  const bytes = new Uint8Array(await attachment.file.arrayBuffer());
  const chunks: string[] = [];
  // Multiples of three let the encoded chunks concatenate without internal padding.
  for (let offset = 0; offset < bytes.length; offset += 0x6000) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 0x6000))));
  }
  return { type: 'file', mediaType: attachment.mediaType, data: chunks.join('') };
}

export async function videoMedia(attachments: readonly DraftAttachment[], frames: VideoFrameFiles, signal: AbortSignal): Promise<Pick<VideoRequest, 'inputReferences' | 'frameImages'>> {
  const inputReferences: VideoFileInput[] = [];
  const frameImages: { frameType: VideoFrameType; image: VideoFileInput }[] = [];
  for (const attachment of attachments) {
    signal.throwIfAborted();
    inputReferences.push(await videoFile(attachment));
  }
  for (const frameType of videoFrameTypes) {
    signal.throwIfAborted();
    const file = frames[frameType];
    if (file) frameImages.push({ frameType, image: await videoFile(file) });
  }
  signal.throwIfAborted();
  return { inputReferences, frameImages };
}
