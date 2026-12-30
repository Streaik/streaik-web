import { GatewayError } from '@streaik/gateway';
import type { ChatMessageMetadata, Gateway, Transcript } from '@streaik/gateway';
import { commitOnSilence } from './chatTranscriptionTurns.ts';
import type { TranscriptionTurns } from './chatTranscriptionTurns.ts';
import type { capturePcm } from './liveTranscription.ts';

type Packet = Record<string, unknown>;
type Events = { signal: AbortSignal; stop: AbortSignal; ready(): void; update(result: Transcript, partial: string): void;
  usage?: (metadata: ChatMessageMetadata) => void };
type Ticket = { url: string; secret: string };
const rate = 16000, bytesPerSecond = rate * 2;
const invalid = () => new GatewayError('Invalid or interrupted MeetWave session.');
const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const join = (left: string, right: string, tight: boolean) => left + (left && !tight ? ' ' : '') + right;

// Phrase finals can be forced mid-word. Only a local pause covered by finalized audio can consume a turn.
export function meetWavePhrases(events: Pick<Events, 'stop' | 'update'>, turns?: TranscriptionTurns) {
  const segments: Transcript['segments'] = [], words: unknown[] = [], pauses: number[] = [];
  let confirmed = '', pending = '', partial = '', partialEnd = 0, end = 0, audio = 0, lastSpeech = 0, speaking = false;
  function commit() {
    if (!turns || events.stop.aborted || !pending || partial || !pauses.length) return;
    while (pauses.length && pauses[0] < end - 0.8) pauses.shift();
    // At a forced boundary even one more speech frame may be the rest of a split word.
    const tolerance = end - segments.at(-1)!.startSecond >= 19.8 ? 0 : 0.25;
    if (!pauses.length || end + tolerance < pauses[0]) return;
    pauses.shift();
    const text = pending.trim();
    pending = '';
    turns.preview('');
    if (text) turns.turn(text);
  }
  const detect = commitOnSilence(() => {}, () => { speaking = false; pauses.push(lastSpeech); commit(); }, rate, {
    quietMs: 800, maxMs: Infinity, speech() {
      lastSpeech = audio / bytesPerSecond;
      if (!speaking) turns?.speechStarted?.();
      speaking = true;
    },
  });
  return {
    get end() { return end; },
    audio(frame: ArrayBuffer) { audio += frame.byteLength; if (turns && !events.stop.aborted) detect(frame); },
    receive(packet: Packet) {
      const { start, end: through, text, joins_previous: tight } = packet;
      if (!time(start) || !time(through) || through < start || typeof text !== 'string') throw invalid();
      if (through <= end || !text.trim()) return;
      if (packet.type === 'partial') {
        partial = text; partialEnd = through;
      } else {
        confirmed = join(confirmed, text, tight === true);
        if (turns) pending = join(pending, text, tight === true);
        segments.push({ text, startSecond: start, endSecond: through });
        if (Array.isArray(packet.words)) words.push(...packet.words);
        end = through;
        if (partialEnd <= end || start <= partialEnd && partialEnd - end < 0.25) partial = '';
      }
      events.update({ text: confirmed, durationInSeconds: end, segments: [...segments], words: [...words] }, partial);
      if (!events.stop.aborted) turns?.preview(join(pending, partial, tight === true).trim());
      if (packet.type === 'final') commit();
    },
  };
}

export async function runMeetWave(stream: MediaStream, model: string, options: Parameters<Gateway['liveTranscriptionCredential']>[1],
  gateway: Pick<Gateway, 'liveTranscriptionCredential' | 'completedTranscription'>, first: Ticket, events: Events,
  turns: TranscriptionTurns | undefined, capture: typeof capturePcm) {
  const config = typeof options === 'string' ? { language: options } : options;
  const language = model.split('/')[2] ?? config?.native?.language ?? config?.language ?? 'auto';
  const tier = config?.native?.tier ?? 'text';
  if (typeof language !== 'string' || (turns && !/^(en|es|pt|ru|de|fr|it)$/.test(language)) ||
      typeof tier !== 'string' || !['text', 'speakers', 'names'].includes(tier)) throw invalid();
  const phrases = meetWavePhrases(events, turns);
  const { stop, signal } = events;
  const backlog: ArrayBuffer[] = [];
  let session = '', transcript = '', ack = 0, sent = 0, recorded = 0, ticket = first;
  let mic: Awaited<ReturnType<typeof capture>> | undefined;
  let pump = () => {}, fail = () => {}, finished = false, draining = false, failed = false;
  function write(frame: ArrayBuffer) {
    if (finished || failed || !frame.byteLength) return;
    if (frame.byteLength % 2 || frame.byteLength > bytesPerSecond || recorded + frame.byteLength - ack > 120 * bytesPerSecond) {
      failed = true; return fail();
    }
    recorded += frame.byteLength;
    backlog.push(frame);
    phrases.audio(frame);
    pump();
  }
  async function finish() {
    if (draining) return;
    draining = true;
    try { await mic?.flush(); mic?.close(); finished = true; pump(); } catch { fail(); }
  }
  async function connect(): Promise<boolean> {
    signal.throwIfAborted();
    if (failed) throw invalid();
    if (ticket.url !== 'wss://stream.meetwave.io/v1/stream' || !/^mwst_[\w.~-]{1,4091}$/.test(ticket.secret)) throw invalid();
    const socket = new WebSocket(`${ticket.url}?token=${encodeURIComponent(ticket.secret)}`);
    let active = true, ready = false, stopping = false;
    try {
      return await new Promise<boolean>((resolve, reject) => {
        function settle(retry?: boolean) {
          if (!active) return;
          active = false; clearTimeout(timer); signal.removeEventListener('abort', abort);
          if (retry == null) reject(signal.reason ?? invalid()); else resolve(retry);
        }
        const abort = () => settle();
        fail = abort;
        let timer = setTimeout(abort, 25000);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) return abort();
        let index = 0;
        pump = () => {
          if (!active || !ready || stopping || socket.readyState !== WebSocket.OPEN) return;
          try {
            while (index < backlog.length) {
              let frame = backlog[index++];
              if (frame.byteLength < 640 && index < backlog.length) {
                const next = backlog[index++], joined = new Uint8Array(frame.byteLength + next.byteLength);
                joined.set(new Uint8Array(frame)); joined.set(new Uint8Array(next), frame.byteLength); frame = joined.buffer;
              }
              if (frame.byteLength < 640) { if (!finished) { index--; return; } break; }
              if (socket.bufferedAmount > 120 * bytesPerSecond) return abort();
              socket.send(frame); sent += frame.byteLength;
            }
            if (finished) { stopping = true; socket.send(JSON.stringify({ type: 'stop' })); timer = setTimeout(abort, 15000); }
          } catch { abort(); }
        };
        socket.onopen = () => {
          if (!active) return;
          socket.send(JSON.stringify({ type: 'config', tier, language, encoding: 'pcm_s16le', sample_rate: rate,
            ...(session && { resume: { session_id: session, from_s: ack / bytesPerSecond, last_final_end: phrases.end } }) }));
        };
        socket.onclose = e => settle(session && mic && [1001, 1006, 1011, 1012, 1013].includes(e.code) ? true : undefined);
        socket.onmessage = async e => {
          if (!active) return;
          try {
            if (typeof e.data !== 'string' || e.data.length > 2_000_000) throw invalid();
            const packet: Packet = JSON.parse(e.data);
            if (packet.type === 'ready') {
              if (ready || typeof packet.session_id !== 'string' || !packet.session_id || typeof packet.transcript_id !== 'string' ||
                  !/^tr_[\w-]+$/.test(packet.transcript_id) || (session && (packet.session_id !== session || packet.transcript_id !== transcript)) ||
                  typeof packet.live !== 'boolean' || (turns && !packet.live)) throw invalid();
              session = packet.session_id; transcript = packet.transcript_id;
              ready = true; clearTimeout(timer); sent = ack;
              if (!mic && !stop.aborted) {
                mic = await capture(stream, rate, signal, AbortSignal.any([signal, AbortSignal.timeout(15000)]), write, 1600, true);
                if (!active) { mic.close(); return; }
                if (!stop.aborted) events.ready();
              }
              if (stop.aborted) await finish();
              pump();
            } else if (!ready) throw invalid();
            else if (packet.type === 'ack' && time(packet.audio_s)) {
              const next = Math.round(packet.audio_s * rate) * 2;
              if (next < ack || next > sent) throw invalid();
              while (ack < next) {
                const head = backlog[0], drop = Math.min(head.byteLength, next - ack);
                if (drop === head.byteLength) { backlog.shift(); index--; } else backlog[0] = head.slice(drop);
                ack += drop;
              }
            } else if (packet.type === 'final' || packet.type === 'partial') phrases.receive(packet);
            else if (packet.type === 'stopped' && stopping && packet.transcript_id === transcript &&
                (packet.status === 'processing' || packet.status === 'completed')) settle(false);
            else if (packet.type !== 'warning') throw invalid();
          } catch { abort(); }
        };
      });
    } finally { socket.close(); }
  }
  stop.addEventListener('abort', finish, { once: true });
  try {
    if (stop.aborted) return;
    for (let attempts = 0; await connect(); attempts++) {
      if (attempts >= 3) throw invalid();
      const next = await gateway.liveTranscriptionCredential(model, options, AbortSignal.any([signal, AbortSignal.timeout(15000)]));
      if (next.provider !== 'meetwave') throw invalid();
      ticket = next;
    }
    const result = await gateway.completedTranscription(model, transcript, signal);
    signal.throwIfAborted();
    events.update(result, '');
    if (result.providerMetadata?.gateway) events.usage?.({ model, providerMetadata: result.providerMetadata });
  } finally { stop.removeEventListener('abort', finish); mic?.close(); }
}
