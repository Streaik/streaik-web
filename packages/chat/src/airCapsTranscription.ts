import type { Transcript } from '@streaik/gateway';
import type { TranscriptionTurns } from './chatTranscriptionTurns.ts';
import type { NativeTranscriptionProtocol } from './nativeSocketTranscription.ts';

type Packet = Record<string, unknown>;
const object = (value: unknown): Packet => value && typeof value === 'object' && !Array.isArray(value) ? value as Packet : {};
const items = (value: unknown) => Array.isArray(value) ? value.map(object) : [];
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const text = (value: unknown) => typeof value === 'string' ? value : '';
const fields = [
  'language', 'smart_format', 'transcript_text', 'word_timestamps', 'end_of_turn', 'end_of_turn_mode', 'end_of_turn_threshold',
  'min_turn_silence_ms', 'max_turn_silence_ms', 'vad_threshold', 'keyterms', 'background_suppression',
  'diarization', 'custom_vocabulary', 'custom_vocabulary_enabled',
];

export function airCapsTranscriptionProtocol(url: string, token: string, model: string, language: string | undefined,
  { update, turns }: { update: (result: Transcript, partial: string) => void; turns?: TranscriptionTurns }, native?: Packet): NativeTranscriptionProtocol {
  const target = new URL(url);
  target.searchParams.set('token', token);
  const live = model === 'aircaps-live-1';
  const options = Object.fromEntries(fields.filter(key => native?.[key] !== undefined).map(key => [key, native![key]]));
  const setup = { ...(language && { language }), ...(live ? (turns ? { end_of_turn: true } : {}) : { diarization: true }),
    transcript_text: 'incremental', ...options, type: 'start', client: 'direct', model, encoding: 'pcm_s16le', sample_rate: 16000, channels: 1 };
  let ready = false, finished = false, transcript = '', finalIndex = 0, turnIndex = 0, words: Packet[] = [], pendingUtterances: Packet[] = [];
  let metadata: Packet = {}, usage: Transcript['realtimeUsage'];
  const finalUtterances: Packet[] = [], tokenLanguages: unknown[] = [];
  const publish = (partial: string) => {
    const segments = finalUtterances.length ? finalUtterances.flatMap(item => typeof item.start === 'number' && typeof item.end === 'number'
      ? [{ text: text(item.text), startSecond: item.start, endSecond: item.end, speaker: text(item.speaker) }] : [])
      : words.flatMap(item => typeof item.start === 'number' && typeof item.end === 'number'
        ? [{ text: text(item.word), startSecond: item.start, endSecond: item.end }] : []);
    update({ text: transcript.slice(0, finalIndex).trim(), segments, language: text(metadata.language) || undefined,
      durationInSeconds: usage?.totalAudioMs === undefined ? undefined : usage.totalAudioMs / 1000,
      realtimeUsage: usage, providerMetadata: { aircapsai: { ...metadata, ...(words.length && { words }),
        ...(finalUtterances.length + pendingUtterances.length && { utterances: [...finalUtterances, ...pendingUtterances] }),
        ...(tokenLanguages.length && { token_languages: tokenLanguages.slice() }) } } }, partial);
  };

  return {
    name: 'AirCaps AI', url: target.href, waitsForReady: true, frameSamples: 320, open: send => send(setup),
    keepalive: send => { if (ready && !finished) send({ type: 'ping' }); },
    audio(bytes, send) {
      if (!ready || finished) return;
      for (let offset = 0; offset < bytes.byteLength; offset += 640) send(bytes.slice(offset, offset + 640));
    },
    end: send => send({ type: 'finish' }),
    receive(event, _send, stopping) {
      if (event.type === 'error') throw new Error('AirCaps AI rejected the microphone session.');
      if (event.type === 'ready') {
        if (ready || event.model !== model || event.encoding !== 'pcm_s16le' || event.sample_rate !== 16000)
          throw new Error('Unexpected AirCaps AI audio configuration.');
        ready = true;
        metadata = { ...event };
        return 'ready';
      }
      if (!ready || finished) return;
      if (event.type === 'transcript') {
        const deletion = count(event.text_delete) ?? 0;
        if (typeof event.text === 'string') transcript = event.text;
        else if (event.text_append !== undefined || event.text_delete !== undefined) {
          if (deletion > transcript.length) throw new Error('Invalid AirCaps AI transcript edit.');
          let keep = transcript.length;
          for (let i = 0; i < deletion; i++) {
            if (!keep) throw new Error('Invalid AirCaps AI transcript edit.');
            const last = transcript.charCodeAt(--keep);
            if (last >= 0xdc00 && last <= 0xdfff && keep && /[\ud800-\udbff]/.test(transcript[keep - 1])) keep--;
          }
          transcript = transcript.slice(0, keep) + text(event.text_append);
        }
        if (transcript.length > 2_000_000) throw new Error('AirCaps AI transcript text limit exceeded.');
        const offset = count(event.word_offset);
        if (offset !== undefined && offset <= words.length && Array.isArray(event.words)) words = [...words.slice(0, offset), ...items(event.words)];
        if (Array.isArray(event.utterances)) {
          const current = items(event.utterances);
          for (const item of current) if (item.is_final === true) finalUtterances.push(item);
          pendingUtterances = current.filter(item => item.is_final !== true);
        }
        if (event.is_final === true && Array.isArray(event.token_languages))
          for (const entry of event.token_languages) tokenLanguages.push(entry);
        const chars = count(event.final_chars);
        finalIndex = event.is_final === true && live ? transcript.length : chars !== undefined
          ? Array.from(transcript).slice(0, chars).join('').length : event.is_final === true ? transcript.length : Math.min(finalIndex, transcript.length);
        const { text: _text, text_delete: _deletion, text_append: _append, words: _words, utterances: _utterances, token_languages: _languages, ...state } = event;
        metadata = { ...metadata, ...state };
        const partial = transcript.slice(finalIndex).trim();
        publish(partial);
        if (turns) {
          turns.preview(partial);
          if (event.is_final === true) {
            const turn = transcript.slice(turnIndex, finalIndex).trim();
            turnIndex = finalIndex;
            if (turn && !/^\p{P}+$/u.test(turn) && !stopping) turns.turn(turn);
          }
        }
      }
      if (event.type === 'finished') {
        finished = true;
        finalIndex = transcript.length;
        pendingUtterances = [];
        usage = { source: 'browser', totalAudioMs: count(event.audio_ms), billedAudioMs: count(event.billed_ms) };
        metadata = { ...metadata, finished: event };
        publish('');
        turns?.preview('');
        return 'done';
      }
    },
  };
}
