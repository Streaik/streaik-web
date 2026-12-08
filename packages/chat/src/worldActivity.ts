import type { ChatMessage } from '@streaik/gateway';

export const worldTool = 'streaik_realtime_world';
export const worldKeys = {
  KeyW: 'key_w', KeyA: 'key_a', KeyS: 'key_s', KeyD: 'key_d',
  ArrowUp: 'arrow_up', ArrowDown: 'arrow_down', ArrowLeft: 'arrow_left', ArrowRight: 'arrow_right',
} as const;
export type WorldKey = typeof worldKeys[keyof typeof worldKeys];
export type WorldAction = { atMs: number } & ({ action: 'key_down' | 'key_up' | 'key_click'; key: WorldKey } | { action: 'text'; text: string });
export type WorldOutcome = 'connecting' | 'generating' | 'completed' | 'interrupted' | 'failed' | 'unconfirmed';
export type WorldIssue = 'setup' | 'google' | 'transport' | 'reconnection';
export const maxWorldPromptBytes = 16 * 1024;
export const maxWorldInlineBytes = 8 * 1024 * 1024;

type AudioBlock = { type: 'audio'; mimeType: string; data: string };
type VideoBlock = { type: 'resource'; resource: { uri: string; mimeType: string; blob: string } };
export type WorldOutput = {
  content: (AudioBlock | VideoBlock)[];
  structuredContent: { world: { version: 1; outcome: WorldOutcome; actions: readonly WorldAction[]; durationMs?: number;
    issue?: WorldIssue; stopUnconfirmed?: true } };
};

export function worldOutput(outcome: WorldOutcome, actions: readonly WorldAction[] = [], content: WorldOutput['content'] = [],
  durationMs?: number, issue?: WorldIssue, stopUnconfirmed?: true): WorldOutput {
  return { content, structuredContent: { world: { version: 1, outcome, actions, ...(durationMs !== undefined && { durationMs }),
    ...(issue && { issue }), ...(stopUnconfirmed && { stopUnconfirmed }) } } };
}

export function isWorldPart(part: ChatMessage['parts'][number]) {
  return part.type === 'dynamic-tool' && part.toolName === worldTool;
}

/** A world is a local UI activity, never a tool definition or provider result. */
export function withoutWorldActivities(messages: ChatMessage[]): ChatMessage[] {
  return messages.flatMap(message => {
    if (!message.parts.some(isWorldPart)) return [message];
    const parts = message.parts.filter(part => !isWorldPart(part));
    return parts.length ? [{ ...message, parts }] : [];
  });
}

export function readWorldOutput(output: unknown): WorldOutput | undefined {
  const item = output as Partial<WorldOutput> | null;
  const world = item?.structuredContent?.world;
  if (world?.version === 1 && Array.isArray(world.actions) && Array.isArray(item?.content) &&
      ['connecting', 'generating', 'completed', 'interrupted', 'failed', 'unconfirmed'].includes(world.outcome)) return item as WorldOutput;
}

export function worldMedia(output: WorldOutput) {
  const audio = output.content.find(block => block?.type === 'audio' && /^audio\/(webm|mp4)$/.test(block.mimeType));
  const video = output.content.find(block => block?.type === 'resource' && /^video\/(webm|mp4)$/.test(block.resource?.mimeType));
  return {
    audio: audio?.type === 'audio' ? { mimeType: audio.mimeType, data: audio.data } : undefined,
    video: video?.type === 'resource' ? { mimeType: video.resource.mimeType, data: video.resource.blob } : undefined,
  };
}

export function remainingWorldInlineBytes(messages: readonly ChatMessage[]) {
  let remaining = maxWorldInlineBytes;
  for (const message of messages) for (const part of message.parts) {
    const result = isWorldPart(part) && 'output' in part ? readWorldOutput(part.output) : undefined;
    if (result) for (const media of Object.values(worldMedia(result))) if (typeof media?.data === 'string') remaining -= media.data.length;
  }
  return Math.max(0, remaining);
}
