export type MarkdownPreview = { name: string; text: string; truncated: boolean };

export const maxMarkdownPreview = 64_000;

export function markdownPreview(name: string, text: string): MarkdownPreview {
  return { name, text: text.slice(0, maxMarkdownPreview), truncated: text.length > maxMarkdownPreview };
}

export function isMarkdownMime(type?: string) {
  return type === 'text/markdown' || type === 'text/x-markdown';
}
