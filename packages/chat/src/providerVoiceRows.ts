import type { VoiceCallbacks } from './voiceConversation.ts';
import type { ChatMessageMetadata } from '@streaik/gateway';

export function providerVoiceRows(events: VoiceCallbacks) {
  const items = new Map<string, { id: string; text: string; final: boolean }>();
  return (role: 'user' | 'assistant', segment: string, content: unknown, final: boolean, append = false, metadata?: ChatMessageMetadata) => {
    if (typeof content !== 'string' || !content.trim() || content.length > 128_000 || segment.length > 256) return;
    const key = `${role}:${segment}`;
    const previous = items.get(key);
    if (previous?.final || !previous && items.size >= 4096) return;
    const id = previous?.id ?? crypto.randomUUID();
    const text = append ? (previous?.text ?? '') + content : content;
    if (text.length > 128_000) return;
    items.set(key, { id, text, final });
    events.publish({ id, role, parts: [{ type: 'text', text }], ...(metadata !== undefined && { metadata }) });
  };
}
