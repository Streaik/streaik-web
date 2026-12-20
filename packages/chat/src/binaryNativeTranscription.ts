import type { BinaryNativeTranscriptionCredential, Transcript, TranscriptSegment } from '@streaik/gateway';
import type { TranscriptionTurns } from './chatTranscriptionTurns';
import type { NativeTranscriptionProtocol } from './nativeSocketTranscription';

type Event = Record<string, unknown>;
const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Event : {};
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
const text = (value: unknown) => {
  if (typeof value !== 'string' || value.length > 2_000_000) throw new Error('Invalid transcription text');
  return value;
};
const audio: NativeTranscriptionProtocol['audio'] = (bytes, send) => send(bytes);

export function binaryNativeTranscription(credential: BinaryNativeTranscriptionCredential, model: string, language: string | undefined,
  update: (result: Transcript, partial: string) => void, turns?: TranscriptionTurns, options?: Record<string, unknown>): NativeTranscriptionProtocol {
  const { url, secret, provider } = credential;
  const target = new URL(url);
  const native = model.slice(provider.length + 1);
  const lang = language?.trim().toLowerCase();
  const segments: TranscriptSegment[] = [];
  const seen = new Set<string>();
  let confirmed = '';
  const publish = (partial = '', locale?: string) => update({ text: confirmed, segments: [...segments], language: locale,
    durationInSeconds: segments.at(-1)?.endSecond }, partial);
  function commit(value: string, separator: string, start?: number, end?: number, id?: string) {
    if (!value) return false;
    const timed = start !== undefined && end !== undefined && end >= start;
    const key = id ?? (timed ? JSON.stringify([start, end, value]) : undefined);
    if (key !== undefined && seen.has(key)) return false;
    if (seen.size >= 100_000 || segments.length >= 100_000 || confirmed.length + separator.length + value.length > 2_000_000)
      throw new Error('Transcription limit exceeded');
    if (key !== undefined) seen.add(key);
    confirmed += (confirmed ? separator : '') + value;
    if (timed) segments.push({ text: value, startSecond: start, endSecond: end });
    return true;
  }
  function wordTimes(event: Event) {
    let start: number | undefined, end: number | undefined;
    for (const word of Array.isArray(event.words) ? event.words : []) {
      const { start: from, end: to } = object(word);
      const a = number(from), b = number(to);
      if (a === undefined || b === undefined || b < a) continue;
      start = start === undefined ? a : Math.min(start, a);
      end = end === undefined ? b : Math.max(end, b);
    }
    return { start: number(event.start) ?? start, end: number(event.end) ?? end };
  }

  if (provider === 'speechmatics') {
    const agent = native === 'linden-1';
    const multilingual = native === 'melia-1' || native === 'oak-1';
    const locale = multilingual ? 'multi' : lang || 'en';
    if (!multilingual && (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(locale) || locale === 'auto')) throw new Error('Choose a Speechmatics language.');
    const { region: _region, ...config } = options ?? {};
    const setup = { ...config, message: 'StartRecognition', audio_format: { type: 'raw', encoding: 'pcm_s16le', sample_rate: 16000 },
      transcription_config: { ...object(options?.transcription_config), model: native, language: locale, enable_partials: true },
      ...(agent && { turn_config: { turn_detection_mode: 'vad' } }) };
    target.searchParams.set('jwt', secret);
    let sent = 0, acknowledged = 0, ready = false, delimiter = ' ';
    return { name: 'Speechmatics', url: target.href, waitsForReady: true, open: send => send(setup),
      audio: (bytes, send) => {
        if (sent - acknowledged >= 1000) throw new Error('Speechmatics audio backlog');
        send(bytes);
        sent++;
      },
      end: send => send({ message: 'EndOfStream', last_seq_no: sent }),
      receive(event, _send, stopping) {
        const kind = event.message;
        if (kind === 'Error') throw new Error('Speechmatics rejected the session');
        if (kind === 'RecognitionStarted') {
          if (ready) throw new Error('Duplicate recognition start');
          ready = true;
          const value = object(event.language_pack_info).word_delimiter;
          if (typeof value === 'string' && value.length < 8) delimiter = value;
          return 'ready';
        }
        if (!ready) return;
        if (kind === 'AudioAdded') {
          const sequence = event.seq_no;
          if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < acknowledged || sequence > sent)
            throw new Error('Invalid Speechmatics acknowledgement');
          acknowledged = sequence;
        } else if (kind === 'EndOfTranscript') {
          if (!stopping) throw new Error('Speechmatics ended early');
          publish('', locale);
          return 'done';
        } else if (kind === (agent ? 'AddSegment' : 'AddTranscript') || kind === (agent ? 'AddPartialSegment' : 'AddPartialTranscript')) {
          const metadata = object(event.metadata);
          const value = text(agent ? object(event.segment).transcript : metadata.transcript);
          const start = number(metadata.start_time), end = number(metadata.end_time);
          if (start === undefined || end === undefined || end < start) throw new Error('Invalid Speechmatics segment');
          const space = agent && !/\s$/.test(confirmed) && !/^[\s.,!?;:]/.test(value) ? delimiter : '';
          const final = kind === 'AddSegment' || kind === 'AddTranscript';
          if (final) commit(value, space, start, end);
          publish(final ? '' : value, locale);
        }
      } };
  }

  if (provider === 'smallestai') {
    const locale = lang || 'en';
    if (native === 'pulse-2' && locale !== 'en') throw new Error('Smallest AI Pulse 2 supports English only.');
    for (const [key, value] of Object.entries({ api_key: secret, language: locale, sample_rate: '16000', encoding: 'linear16', word_timestamps: 'true' }))
      target.searchParams.set(key, value);
    return { name: 'Smallest AI', url: target.href, audio,
      keepalive: send => send({ type: 'keepalive' }), end: send => send({ type: 'close_stream' }),
      receive(event, _send, stopping) {
        if (event.type === 'error') throw new Error('Smallest AI rejected the session');
        if (event.type !== 'transcription') return;
        if (event.is_last === true && !stopping) throw new Error('Smallest AI ended early');
        const value = text(event.transcript ?? event.transcription ?? '').trim();
        const final = event.is_final === true;
        if (final) { const { start, end } = wordTimes(event); commit(value, ' ', start, end); }
        publish(final || event.is_last === true ? '' : value, locale);
        if (event.is_last === true) return 'done';
      } };
  }

  const auto = native.startsWith('transcription/realtime/auto/');
  target.searchParams.set('encoding', 'pcm_s16le');
  target.searchParams.set('sample_rate', '16000');
  if (native.endsWith('/ink-whisper') && lang) target.searchParams.set('language', lang);
  target.searchParams.set('access_token', secret);
  const recentTurns = new Set<string>();
  return { name: 'Cartesia', url: target.href, audio,
    waitsForReady: true, finishOnNormalClose: true,
    end: send => send(auto ? { type: 'close' } : 'finalize'),
    receive(event, send, stopping) {
      const type = event.type;
      if (type === 'error') throw new Error('Cartesia rejected the session');
      if (type === 'connected') return 'ready';
      if (type === 'done' && stopping) { publish(); return 'done'; }
      if (type === 'flush_done' && stopping) {
        if (!auto) send('close');
        publish();
        return 'done';
      }
      const final = auto ? type === 'turn.end' : type === 'transcript' && event.is_final === true;
      if (!final && !(auto ? type === 'turn.update' || type === 'turn.eager_end' : type === 'transcript')) return;
      const value = text((auto ? event.transcript : event.text) ?? '');
      if (final) {
        const { start, end } = wordTimes(event);
        const id = typeof event.turn_id === 'string' && event.turn_id.length <= 256 ? event.turn_id : undefined;
        if (turns && auto) {
          const key = id ?? (start !== undefined && end !== undefined ? JSON.stringify([start, end, value]) : undefined);
          if (key !== undefined && recentTurns.has(key)) return;
          if (key !== undefined) {
            recentTurns.add(key);
            if (recentTurns.size > 256) recentTurns.delete(recentTurns.values().next().value!);
          }
          const turn = value.trim();
          turns.preview('');
          if (!stopping && turn && turn.length <= 16_000) turns.turn(turn);
          return;
        }
        commit(value, auto ? ' ' : '', start, end, id);
      }
      if (auto) turns?.preview(final ? '' : value);
      publish(final ? '' : value);
    } };
}
