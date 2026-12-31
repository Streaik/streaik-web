import type { ChatMessageMetadata, Transcript } from '@streaik/gateway';
import type { TranscriptionTurns } from './chatTranscriptionTurns.ts';

type Frame = Record<string, unknown>;

export function fourHzTranscript(update: (value: Transcript, draft: string) => void, turns?: TranscriptionTurns,
  report?: (metadata: ChatMessageMetadata) => void) {
  const settled = new Map<number, Frame>(), drafts = new Map<number, string>();
  const enhancements: Frame[] = [];
  let begin: Frame | undefined, termination: Frame | undefined;
  const ordered = <T>(items: Map<number, T>) => [...items.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
  return (event: Frame) => {
    if (event.type === 'Begin') { begin = event; return; }
    if (event.type === 'Turn') {
      const id = event.turn_order;
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || typeof event.transcript !== 'string' || settled.has(id)) return;
      const value = event.transcript.trim();
      if (event.end_of_turn === true) {
        drafts.delete(id);
        settled.set(id, event);
        turns?.preview(ordered(drafts).join(' '));
        if (value) turns?.turn(value);
      } else {
        if (!drafts.has(id) && value) turns?.speechStarted?.();
        drafts.set(id, value);
        turns?.preview(ordered(drafts).join(' '));
      }
    } else if (event.type === 'FourHzPostprocessing' || event.type === 'emotion.bucket') enhancements.push(event);
    else if (event.type === 'Termination') termination = event;
    else return;
    const final = ordered(settled);
    const providerMetadata = { fourhz: { begin, turns: final, enhancements, termination } };
    if (termination) report?.({ providerMetadata: { fourhz: { ...providerMetadata.fourhz, usage: termination, usageScope: 'transcription', usageFinal: true } },
      ...(typeof termination.audio_duration_seconds === 'number' && { usage: { durationInSeconds: termination.audio_duration_seconds } }) });
    if (!turns) update({ text: final.map(item => item.transcript).join(' ').trim(), segments: [], providerMetadata,
      durationInSeconds: typeof termination?.audio_duration_seconds === 'number' ? termination.audio_duration_seconds : undefined }, ordered(drafts).join(' '));
  };
}
