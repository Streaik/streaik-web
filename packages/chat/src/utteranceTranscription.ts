import type { Transcript } from '@streaik/gateway';
import { commitOnSilence, type TranscriptionTurns } from './chatTranscriptionTurns.ts';
import type { NativeTranscriptionProtocol } from './nativeSocketTranscription.ts';

type Ticket = { url: string; secret: string };
type Update = (result: Transcript, partial: string) => void;
type Packet = Record<string, unknown>;
type Send = Parameters<NativeTranscriptionProtocol['audio']>[1];
const join = (...items: string[]) => items.filter(Boolean).join(' ');
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

export function duudlagaTranscription(ticket: Ticket, languages: unknown, update: Update, turns?: TranscriptionTurns): NativeTranscriptionProtocol {
  const url = new URL(ticket.url);
  const codes = Array.isArray(languages) ? languages.join(',') : text(languages);
  if (codes && codes !== 'auto') url.searchParams.set('languages', codes);
  let confirmed = '', fragment = '', ended = 0, speaking = false;
  let send: Send;
  const vad = commitOnSilence(() => {}, () => { speaking = false; send({ type: 'finalize' }); }, 16000,
    { quietMs: 550, maxMs: 120000, speech() { if (!speaking) turns?.speechStarted?.(); speaking = true; } });
  return { name: 'Duudlaga', url: url.href, subprotocols: ['duudlaga-bearer', ticket.secret], waitsForReady: !!turns,
    frameSamples: 640, open(write) { if (turns) write({ type: 'hello' }); },
    audio(bytes, write) { send = write; write(bytes); if (turns) vad(bytes); },
    end(write) { write({ type: 'stop' }); },
    receive(p) {
      if (p.type === 'error') throw new Error('Duudlaga transcription failed');
      if (p.type === 'hello') {
        if (!Array.isArray(p.features) || !p.features.includes('finalize')) throw new Error('Finalize unavailable');
        return 'ready';
      }
      if (p.type === 'final' && p.complete === true) return 'done';
      const value = text(p.text);
      if (turns && (!Number.isSafeInteger(p.seq) || Number(p.seq) <= ended)) return;
      if (p.type === 'utterance_end' && turns) {
        ended = Number(p.seq);
        fragment = '';
        confirmed = join(confirmed, value);
        turns.preview('');
        if (value) turns.turn(value);
      } else if (p.type === 'final') {
        if (turns) fragment = join(fragment, value); else confirmed = join(confirmed, value);
      }
      const partial = join(fragment, p.type === 'interim' ? value : '');
      update({ text: confirmed, segments: [] }, partial);
      if (partial) turns?.preview(partial);
    } };
}

export function commitTranscription(ticket: Ticket, language: string | undefined, update: Update, turns?: TranscriptionTurns): NativeTranscriptionProtocol {
  const url = new URL(ticket.url);
  url.searchParams.set('ticket', ticket.secret);
  const start = { type: 'start', language: language || 'auto', audio_format: 'pcm_s16le', sample_rate: 16000, channels: 1, word_timestamps: true };
  const pending: (ArrayBuffer | null)[] = [], clips: Packet[] = [];
  let current = 0, busy = false, speaking = false, offset = 0, send: Send;
  const result: Transcript = { text: '', segments: [], providerMetadata: { voicelab: { clips } } };
  function pump() {
    while (!busy && pending.length) {
      const bytes = pending.shift();
      if (bytes) {
        if (!current) send(start);
        current += bytes.byteLength;
        send(bytes);
      } else if (current) {
        busy = true;
        send(current < 3200 ? { action: 'interrupt' } : { type: 'commit' });
      }
    }
  }
  function push(bytes: ArrayBuffer | null) {
    if (pending.length >= 1800) throw new Error('VoiceLab transcription stalled');
    pending.push(bytes); pump();
  }
  const vad = commitOnSilence(push, () => { speaking = false; push(null); }, 16000,
    { quietMs: 550, maxMs: 34500, speech() { if (!speaking) turns?.speechStarted?.(); speaking = true; } });
  return { name: 'VoiceLab', url: url.href, frameSamples: 640, waitsForReady: true,
    audio(bytes, write) { send = write; vad(bytes); },
    end() { if (pending.length || current && !busy) push(null); return !busy; },
    receive(p, write, stopping) {
      send = write;
      if (p.event === 'ready') {
        if (p.audio_format !== 'pcm_s16le' || p.sample_rate !== 16000 || p.channels !== 1) throw new Error('Invalid VoiceLab format');
        return 'ready';
      }
      if (p.event === 'error' && !['no_speech_detected', 'audio_too_long'].includes(String(p.code))) throw new Error('VoiceLab transcription failed');
      if (!busy || !['final', 'interrupted', 'error'].includes(String(p.event))) return;
      if (!speaking) turns?.preview('');
      if (p.event === 'final') {
        const value = text(p.text);
        result.text = join(result.text, value);
        clips.push(p);
        result.language = text(p.language);
        if (Array.isArray(p.segments)) for (const s of p.segments) {
          result.segments.push({ text: s.text, startSecond: offset + s.start_ms / 1000, endSecond: offset + s.end_ms / 1000 });
          if (Array.isArray(s.words)) result.words = [...result.words ?? [], ...s.words.map((w: Packet) => ({ text: w.text,
            startSecond: offset + Number(w.start_ms) / 1000, endSecond: offset + Number(w.end_ms) / 1000 }))];
        }
        offset += typeof p.duration_ms === 'number' ? p.duration_ms / 1000 : current / 32000;
        result.durationInSeconds = offset;
        update({ ...result, segments: [...result.segments] }, '');
        if (value && !stopping) turns?.turn(value);
      }
      current = 0; busy = false; pump();
      if (stopping && !busy) return 'done';
    } };
}

export function sadoTranscript(update: Update, turns?: TranscriptionTurns) {
  const partial = new Map<number, string>(), seen = new Set<number>();
  const segments: Transcript['segments'] = [], metadata: Packet[] = [];
  return (p: Packet) => {
    const id = p.segment_id;
    if (p.type !== 'partial' && p.type !== 'final') { metadata.push(p); return; }
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || seen.has(id)) return;
    const value = text(p.text);
    if (value && !partial.has(id)) turns?.speechStarted?.();
    if (p.type === 'partial') partial.set(id, value);
    else {
      partial.delete(id); seen.add(id); metadata.push(p);
      if (value) segments.push({ text: value, startSecond: Number(p.start_ms) / 1000, endSecond: Number(p.end_ms) / 1000 });
    }
    const preview = join(...partial.values());
    update({ text: join(...segments.map(s => s.text)), segments: [...segments], language: text(p.language),
      providerMetadata: { voicelab: { events: metadata } } }, preview);
    turns?.preview(preview);
    if (p.type === 'final' && value) turns?.turn(value);
  };
}
