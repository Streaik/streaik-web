import type { Transcript } from '@streaik/gateway';
import type { NativeTranscriptionProtocol } from './nativeSocketTranscription.ts';
import type { TranscriptionTurns } from './chatTranscriptionTurns.ts';

type Packet = Record<string, unknown>;
type Final = { segment_id: number; text: string; start: number; end: number; speaker?: string; words: Packet[]; end_reason?: unknown };
const speaker = (value: unknown) => typeof value === 'string' ? value : undefined;

export function vatisTranscription(url: string, token: string, model: string,
  { update, turns }: { update: (result: Transcript, partial: string) => void; turns?: TranscriptionTurns }, options: Packet = {}): NativeTranscriptionProtocol {
  const invalid = () => new Error('Invalid Vatis Tech session.');
  if (!/^vatis_[a-z0-9_]+_realtime$/.test(model) || url !== `wss://api.eu.vatis.tech/v1/speech-to-text/realtime?model_id=${model}` ||
      !/^vatis_tk_[A-Za-z0-9._~-]{1,4096}$/.test(token) || options.multichannel === true) throw invalid();
  const target = new URL(url);
  const commit = turns ? 'turn' : options.commit ?? 'vad';
  if (commit !== 'turn' && commit !== 'manual' && commit !== 'vad') throw invalid();
  const query = target.searchParams;
  for (const [key, value] of Object.entries({ token, encoding: 'pcm_s16le', sample_rate: 16000, commit, store: false, improve_model: false }))
    query.set(key, String(value));
  function number(name: string, min: number, max: number, fallback: number) {
    const value = options[name] ?? fallback;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw invalid();
    query.set(name, String(value));
  }
  if (commit === 'turn') {
    if (!model.startsWith('vatis_ro_')) throw invalid();
    number('turn_sensitivity', 0, 1, 0.5);
  }
  if (commit !== 'manual') number('vad_silence_s', 0.2, 3, 1.5);
  if (options.speaker_updates && !options.diarize) throw invalid();
  for (const key of ['timestamps', 'diarize', 'num_speakers', 'speaker_updates', 'numbers', 'punctuation', 'remove_fillers', 'vocabulary_id', 'vocabulary_strength']) {
    const value = options[key];
    if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string' && value.trim()) query.set(key, String(value));
  }
  const finals = new Map<number, Final>();
  let partial = '', ready = false, size = 0;
  const heard: string[] = [];
  function publish(duration?: number) {
    if (turns) return;
    const rows = [...finals.values()];
    update({ text: rows.map(row => row.text).join(' '), durationInSeconds: duration,
      segments: rows.map(({ text, start, end, speaker }) => ({ text, startSecond: start, endSecond: end, speaker })),
      words: rows.flatMap(row => row.words), providerMetadata: { 'vatistech': { segments: rows } } }, partial);
  }
  return {
    name: 'Vatis Tech', url: target.href, waitsForReady: true, frameSamples: 1600,
    audio(bytes, send) {
      if (!ready || bytes.byteLength % 2 || bytes.byteLength > 32000) throw invalid();
      if (bytes.byteLength) send(bytes);
    },
    keepalive: send => send({ type: 'ping' }),
    end(send) { if (commit === 'manual') send({ type: 'commit' }); send({ type: 'end' }); },
    receive(packet, _send, stopping) {
      const { type, segment_id: id, text, start, end, end_reason } = packet;
      if (type === 'error') throw invalid();
      if (type === 'session.started') {
        const config = packet.config as Packet | undefined;
        if (ready || packet.model_id !== model || config?.commit !== commit || config.store === true || config.improve_model === true) throw invalid();
        ready = true;
        return 'ready';
      }
      if (!ready) return;
      if (type === 'session.ended') { partial = ''; publish(typeof packet.duration_s === 'number' ? packet.duration_s : undefined); return 'done'; }
      if (typeof id !== 'number' || !Number.isSafeInteger(id)) return;
      const prior = finals.get(id);
      const words: Packet[] = Array.isArray(packet.words) ? packet.words : [];
      if (type === 'final.speakers' && prior) {
        finals.set(id, { ...prior, speaker: speaker(packet.speaker), words: prior.words.map((word, i) =>
          words[i] ? { ...word, speaker: words[i].speaker } : word) });
        publish();
        return;
      }
      if (prior || typeof text !== 'string' || (type !== 'partial' && type !== 'final')) return;
      if (size + text.length > 2_000_000) throw invalid();
      partial = type === 'partial' ? text.trim() : '';
      if (type === 'final' && text.trim()) {
        if (typeof start !== 'number' || typeof end !== 'number' || start < 0 || end < start) throw invalid();
        size += text.length;
        finals.set(id, { segment_id: id, text, start, end, speaker: speaker(packet.speaker), words, end_reason });
        if (turns && !stopping && end_reason !== 'end') {
          heard.push(text.trim());
          if (end_reason === 'turn' || end_reason === 'pause') {
            turns.preview('');
            turns.turn(heard.splice(0).join(' '));
            return;
          }
        }
      }
      if (!stopping && end_reason !== 'end') turns?.preview([...heard, partial].filter(Boolean).join(' '));
      publish();
    },
  };
}
