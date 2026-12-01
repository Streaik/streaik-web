import type { VideoFileInput, VideoFrameType, VideoRequest } from '@streaik/gateway';
import { httpLink } from './chatAttachments.ts';
import type { DraftAttachment } from './chatAttachments.ts';

export type VideoAttachmentRole = 'reference' | 'image' | VideoFrameType;
export type VideoAttachment = DraftAttachment & { role?: VideoAttachmentRole };
export type VideoDraft = { prompt: string; attachments: VideoAttachment[] };
export const videoAttachmentAccept = 'image/*,video/*,audio/*';
export const videoAttachmentRoleLabels = {
  reference: 'Input reference', image: 'Input image', first_frame: 'First frame', last_frame: 'Last frame',
} as const satisfies Record<VideoAttachmentRole, string>;

export function isVideoInputMedia(mediaType: string) {
  return /^(image|video|audio)\/[\w.+-]+$/i.test(mediaType);
}

export function canUseAsVideoImage(attachment: VideoAttachment) {
  return attachment.mediaType.startsWith('image/') || ('url' in attachment && !isVideoInputMedia(attachment.mediaType));
}

export function setVideoAttachmentRole(attachments: VideoAttachment[], id: number, role: VideoAttachmentRole) {
  return attachments.map(attachment => attachment.id === id ? { ...attachment, role }
    : role !== 'reference' && attachment.role === role ? { ...attachment, role: 'reference' as const } : attachment);
}

async function videoFile(attachment: VideoAttachment): Promise<VideoFileInput> {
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

export async function videoMedia(attachments: readonly VideoAttachment[], signal: AbortSignal): Promise<Pick<VideoRequest, 'image' | 'inputReferences' | 'frameImages'>> {
  let image: VideoFileInput | undefined;
  const inputReferences: VideoFileInput[] = [];
  const frameImages: { frameType: VideoFrameType; image: VideoFileInput }[] = [];
  for (const attachment of attachments) {
    signal.throwIfAborted();
    const file = await videoFile(attachment);
    switch (attachment.role) {
      case 'image': image = file; break;
      case 'first_frame': case 'last_frame': frameImages.push({ frameType: attachment.role, image: file }); break;
      default: inputReferences.push(file);
    }
  }
  signal.throwIfAborted();
  return { image, inputReferences, frameImages };
}
