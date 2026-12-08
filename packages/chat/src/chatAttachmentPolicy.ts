const bytesPerMb = 1024 * 1024;
export const chatFileSizeRange = { min: 1, max: 100 } as const;
export const chatAttachmentTotalMb = 100;
export const attachmentCountLimit = 10;

export type ChatAttachmentPreferences = { uploadsEnabled: boolean; maxFileMb: number };
export const defaultChatAttachmentPreferences: ChatAttachmentPreferences = { uploadsEnabled: true, maxFileMb: 25 };

export function normalizeChatAttachmentPreferences(value?: Partial<ChatAttachmentPreferences> | null): ChatAttachmentPreferences {
  const size = value?.maxFileMb;
  return {
    uploadsEnabled: typeof value?.uploadsEnabled === 'boolean' ? value.uploadsEnabled : defaultChatAttachmentPreferences.uploadsEnabled,
    maxFileMb: typeof size === 'number' && Number.isFinite(size)
      ? Math.max(chatFileSizeRange.min, Math.min(chatFileSizeRange.max, Math.round(size))) : defaultChatAttachmentPreferences.maxFileMb,
  };
}

export type ChatAttachmentIssue = 'count' | 'disabled' | 'file' | 'total';

export function exceedsChatAttachmentTotal(bytes: number) {
  return bytes > chatAttachmentTotalMb * bytesPerMb;
}

export function chatAttachmentIssue(preferences: ChatAttachmentPreferences, itemCount: number,
  fileSizes: readonly number[], embeddedBytes = 0): ChatAttachmentIssue | undefined {
  if (fileSizes.length && !preferences.uploadsEnabled) return 'disabled';
  if (itemCount > attachmentCountLimit) return 'count';
  if (fileSizes.some(size => size > preferences.maxFileMb * bytesPerMb)) return 'file';
  if (exceedsChatAttachmentTotal(fileSizes.reduce((sum, size) => sum + size, embeddedBytes))) return 'total';
}
