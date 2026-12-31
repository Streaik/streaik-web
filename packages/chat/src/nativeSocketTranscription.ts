import type { NativeSocketTranscriptionCredential, Transcript } from '@streaik/gateway';
import { translatedTranscriptionProtocol } from './translatedTranscription.ts';
import { airCapsTranscriptionProtocol } from './airCapsTranscription.ts';
import { vatisTranscription } from './vatisTranscription.ts';
import type { TranscriptionTurns } from './chatTranscriptionTurns.ts';
import { encode as pack, decode as unpack } from '@msgpack/msgpack';

export const nativeTranscriptionSampleRate = 16000;
const textLimit = 2_000_000;
type Packet = Record<string, unknown>;
type Wire = Packet | ArrayBuffer | string;
type Send = (data: Wire) => void;
type Callbacks = { update: (transcript: Transcript, partial: string) => void; turns?: TranscriptionTurns };
export type NativeTranscriptionProtocol = {
  name: string; url: string; subprotocols?: string[]; waitsForReady?: boolean;
  frameSamples?: number;
  open?: (send: Send) => void;
  keepalive?: (send: Send) => void;
  finishOnNormalClose?: boolean;
  drainMs?: number;
  drained?: () => boolean;
  retryAfterSeconds?: number;
  decode?: (data: unknown) => unknown;
  audio: (bytes: ArrayBuffer, send: Send) => void;
  end: (send: Send) => boolean | void;
  receive: (packet: Packet, send: Send, stopping: boolean) => 'ready' | 'done' | void;
};

const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Packet : {};
const readText = (value: unknown) => {
  if (typeof value !== 'string' || value.length > textLimit) throw new Error('Invalid transcription text');
  return value;
};
const append = (current: string, value: string) => {
  if (current.length + value.length > textLimit) throw new Error('Transcription text limit exceeded');
  return current + value;
};
const milliseconds = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export function nativeTranscriptionProtocol(credential: NativeSocketTranscriptionCredential, model: string, language: string | undefined, callbacks: Callbacks,
  native?: Record<string, unknown>): NativeTranscriptionProtocol {
  const { url, secret, provider } = credential;
  const { update, turns } = callbacks;
  const localModel = model.slice(provider.length + 1);
  const lang = language?.trim().toLowerCase();
  if (provider === 'aquavoice') {
    if (model !== 'aquavoice/dictation' || url !== 'wss://api.aquavoice.com/v1/dictations/ws' || !/^aqcs_[\w.-]{1,8192}$/.test(secret))
      throw new Error('Invalid Aqua Voice credential');
    const target = new URL(url);
    target.searchParams.set('input_format', 'pcm_16000');
    target.searchParams.set('partials', String(native?.partials !== false));
    if (lang) target.searchParams.set('language', lang);
    const context = record(native?.context);
    const boundaries: Packet[] = [];
    let started: Packet | undefined;
    return { name: 'Aqua Voice', url: target.href, subprotocols: ['aqua', secret], waitsForReady: true, frameSamples: 640,
      audio(bytes, send) {
        if (bytes.byteLength % 2) throw new Error('Incomplete PCM sample');
        for (let i = 0; i < bytes.byteLength; i += 262144) send(bytes.slice(i, i + 262144));
      },
      end: send => send({ type: 'input.close' }),
      receive(packet, send) {
        switch (packet.type) {
          case 'dictation.error': throw new Error('Aqua Voice rejected dictation');
          case 'dictation.started':
            if (started) throw new Error('Duplicate Aqua Voice start');
            started = packet;
            if (Object.keys(context).length) send({ type: 'input.context', context });
            return 'ready';
          case 'dictation.speech_started': case 'dictation.speech_ended':
            boundaries.push(packet); return;
          case 'dictation.partial': update({ text: '', segments: [] }, readText(packet.text)); return;
          case 'dictation.done': {
            const ms = milliseconds(packet.audio_duration_ms);
            const value = readText(packet.text);
            update({ text: value, segments: [], language: typeof packet.language === 'string' ? packet.language : undefined,
              ...(ms !== undefined && { durationInSeconds: ms / 1000, usage: { audio_duration_ms: ms } }),
              providerMetadata: { aquavoice: { ...packet, started, boundaries },
                ...(ms !== undefined && { gateway: { cost: ms === 0 ? 0 : Math.max(10, ms / 1000) * 0.49 / 3600 } }) } }, '');
            return 'done';
          }
        }
      } };
  }
  if (provider === 'reson8') {
    if (url !== 'wss://api.reson8.dev/v1/speech-to-text/realtime' || !/^reson8\/(rumble-2|resonant-1)$/.test(model) || !/^[\w.-]{1,8192}$/.test(secret))
      throw new Error('Invalid Reson8 credential');
    const turnMode = native?.mode === 'turns' || (native?.mode == null && !!turns);
    const target = new URL(turnMode ? 'turns' : 'realtime', url);
    const params = target.searchParams;
    params.set('model', localModel);
    params.set('encoding', 'pcm_s16le');
    params.set('sample_rate', String(nativeTranscriptionSampleRate));
    params.set('channels', '1');
    const hint = typeof native?.language === 'string' ? native.language : lang;
    if (hint && hint !== 'auto') params.set('language', hint);
    const fields = ['custom_model_id', 'phrases', 'bias_strength', 'include_words', 'include_confidence', 'filler_mode'];
    if (localModel === 'rumble-2') fields.push('number_format');
    for (const field of ['include_timestamps', 'include_language']) params.set(field, String(native?.[field] ?? true));
    if (turnMode) {
      const eager = native?.eager_turn_probability ?? (localModel === 'rumble-2' ? 0.3 : 0.5);
      const final = native?.final_turn_probability ?? (localModel === 'rumble-2' ? 0.5 : 0.92);
      if (typeof eager !== 'number' || typeof final !== 'number' || !(0 <= eager && eager < final && final <= 1)) throw new Error('Invalid Reson8 thresholds');
      fields.push('eager_turn_probability', 'final_turn_probability');
    } else {
      params.set('include_interim', 'true');
      fields.push('diarize');
      if (native?.diarize === true) fields.push('max_speakers');
    }
    for (const field of fields) if (native?.[field] != null) params.set(field, String(native[field]));
    let active = false, candidate: Packet | undefined, text = '', language: string | undefined;
    const segments: Transcript['segments'] = [], transcripts: Packet[] = [];
    function publish(partial: string) {
      if (turns) turns.preview(partial);
      else update({ text, language, segments: [...segments], providerMetadata: { reson8: { transcripts: [...transcripts] } } }, partial);
    }
    return { name: 'Reson8', url: target.href, subprotocols: ['bearer', secret], frameSamples: 640,
      audio: (bytes, send) => send(bytes), end: send => send(turnMode ? { type: 'flush_request' } : { type: 'flush_request', id: 'stop' }),
      drainMs: 3000, drained: () => turnMode && !active,
      receive(packet, _send, stopping) {
        if (turnMode) {
          if (packet.type === 'turn_start') { active = true; candidate = undefined; publish(''); if (!stopping) turns?.speechStarted?.(); return; }
          if (packet.type === 'turn_end_candidate') { active = true; candidate = packet; publish(readText(packet.text)); return; }
          if (packet.type !== 'turn_end') return;
          active = false;
          if (!candidate) return;
          packet = candidate; candidate = undefined;
        } else {
          if (stopping && packet.type === 'flush_confirmation' && packet.id === 'stop') return 'done';
          if (packet.type !== 'transcript') return;
          if (packet.is_final === false) { publish(readText(packet.text)); return; }
        }
        const next = readText(packet.text).trim();
        if (next) {
          text = append(text, text ? ` ${next}` : next);
          transcripts.push(packet);
          if (typeof packet.language === 'string' && packet.language) language = packet.language;
          const start = milliseconds(packet.start_ms), duration = milliseconds(packet.duration_ms);
          if (start !== undefined && duration !== undefined) segments.push({ text: next, startSecond: start / 1000, endSecond: (start + duration) / 1000,
            ...(typeof packet.speaker_id === 'number' && { speaker: String(packet.speaker_id) }) });
        }
        publish('');
        if (!stopping && next) turns?.turn(next);
        if (turnMode && stopping) return 'done';
      },
    };
  }
  if (provider === 'plotweaver') {
    if (url !== 'wss://api.plotweaver.app/v1/transcriptions/stream' || localModel !== 'storm-asr-2.0' || !/^pw_tmp_[\w.-]{1,4096}$/.test(secret))
      throw new Error('Invalid PlotWeaver credential');
    const target = new URL(url);
    target.searchParams.set('api_key', secret);
    target.searchParams.set('sample_rate', String(nativeTranscriptionSampleRate));
    target.searchParams.set('encoding', 'pcm_s16le');
    const hint = typeof native?.language === 'string' ? native.language : lang;
    if (hint && hint !== 'auto') target.searchParams.set('language', hint);
    const { endpoint_ms, keyterms, domain, format } = native ?? {};
    if (endpoint_ms !== undefined) {
      if (typeof endpoint_ms !== 'number' || !Number.isInteger(endpoint_ms) || endpoint_ms < 200 || endpoint_ms > 5000) throw new Error('Invalid PlotWeaver pause');
      target.searchParams.set('endpoint_ms', String(endpoint_ms));
    }
    if (keyterms !== undefined && (!Array.isArray(keyterms) || keyterms.length > 500 || !keyterms.every(v => typeof v === 'string')))
      throw new Error('Invalid PlotWeaver keyterms');
    const pending = new Map<number, string>(), seen = new Set<number>();
    const utterances: Packet[] = [], segments: Transcript['segments'] = [];
    let text = '', detected: string | undefined;
    function publish(seconds?: number) {
      const partial = [...pending.values()].join(' ');
      if (turns) { turns.preview(partial); return; }
      const usage = seconds === undefined ? undefined : { audio_seconds: seconds };
      update({ text, segments: [...segments], language: detected, durationInSeconds: seconds, usage,
        realtimeUsage: seconds === undefined ? undefined : { source: 'browser', totalAudioMs: Math.round(seconds * 1000) },
        providerMetadata: { plotweaver: { utterances: [...utterances], ...usage },
          ...(seconds !== undefined && { gateway: { cost: seconds * 0.003 / 60 } }) } }, partial);
    }
    return { name: 'PlotWeaver', url: target.href, frameSamples: 640,
      open(send) { if (keyterms !== undefined || domain !== undefined || format !== undefined) send({ event: 'configure', keyterms, domain, format }); },
      audio: (bytes, send) => send(bytes), end: send => send({ event: 'end' }),
      // end flushes an utterance, not the socket. Allow late finals and optional session counters.
      drainMs: 2500, drained: () => pending.size === 0, finishOnNormalClose: true,
      receive(packet, _send, stopping) {
        const { event, utterance_id: id, start_s, end_s, language, languages, audio_seconds } = packet;
        if (event === 'error') {
          const retry = milliseconds(packet.retry_after_s);
          this.retryAfterSeconds = retry;
          throw new Error(`PlotWeaver rejected transcription${retry === undefined ? '' : `; retry after ${retry}s`}`);
        }
        if (event === 'closed') {
          if (typeof audio_seconds === 'number' && Number.isFinite(audio_seconds) && audio_seconds >= 0) publish(audio_seconds);
          return 'done';
        }
        if (event !== 'speech_started' && event !== 'partial' && event !== 'final') return;
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) throw new Error('Invalid PlotWeaver utterance');
        if (seen.has(id)) return;
        if (event === 'speech_started') { if (!pending.has(id)) pending.set(id, ''); return; }
        const next = readText(packet.text).trim();
        if (event === 'partial') pending.set(id, next);
        else {
          pending.delete(id); seen.add(id);
          if (typeof language === 'string') detected = language;
          if (next) {
            text = append(text, text ? ` ${next}` : next);
            if (typeof start_s === 'number' && Number.isFinite(start_s) && start_s >= 0 && typeof end_s === 'number' && Number.isFinite(end_s) && end_s >= start_s)
              segments.push({ text: next, startSecond: start_s, endSecond: end_s });
            utterances.push({ utterance_id: id, text: next, start_s, end_s, language, languages });
          }
        }
        publish();
        if (event === 'final' && next && !stopping) turns?.turn(next);
      },
    };
  }
  if (provider === 'vatistech') return vatisTranscription(url, secret, localModel, callbacks, native);
  if (provider === 'aircapsai') return airCapsTranscriptionProtocol(url, secret, localModel, lang, callbacks, native);
  if (provider === 'voicemaker') {
    const explicit = !lang || lang === 'auto' ? 'en' : lang;
    if (!/^(en|yo|ig|ha|pcm)$/.test(explicit)) throw new Error('VoiceMaker live transcription requires en, yo, ig, ha, or pcm.');
    const target = new URL(url);
    target.searchParams.set('language', explicit);
    target.searchParams.set('sample_rate', String(nativeTranscriptionSampleRate));
    let text = '', ready = false;
    const segments: Transcript['segments'] = [];
    return { name: 'VoiceMaker', url: target.href, subprotocols: ['vmk.v1', `vmk.key.${secret}`], waitsForReady: true,
      audio: (bytes, send) => send(bytes), end: send => send({ type: 'CloseStream' }),
      receive(event, _send, stopping) {
        if (event.type === 'error') throw new Error('VoiceMaker rejected the microphone session');
        if (event.type === 'session.begin') {
          if (ready || event.sample_rate !== nativeTranscriptionSampleRate || event.encoding !== 'linear16' || event.language !== explicit)
            throw new Error('Unexpected VoiceMaker microphone format');
          ready = true;
          return 'ready';
        }
        if (event.type === 'transcript' && ready) {
          const next = readText(event.text).trim();
          const final = event.is_final === true;
          if (turns) {
            turns.preview(final ? '' : next);
            if (final && next && !stopping) turns.turn(next);
          } else {
            if (final && next) {
              text = append(text, text ? ` ${next}` : next);
              if (typeof event.start === 'number' && Number.isFinite(event.start) && event.start >= 0 &&
                  typeof event.end === 'number' && Number.isFinite(event.end) && event.end >= event.start && segments.length < 100_000)
                segments.push({ text: next, startSecond: event.start, endSecond: event.end });
            }
            update({ text, segments: [...segments], language: explicit }, final ? '' : next);
          }
        } else if (event.type === 'session.end') {
          if (!stopping || event.reason !== 'client_close') throw new Error('VoiceMaker ended the microphone session early');
          return 'done';
        }
      },
    };
  }
  if (provider === 'fishaudio') {
    let text = '', detected: string | undefined;
    const segments: Transcript['segments'] = [];
    const frame = (data: Packet) => Uint8Array.from(pack(data)).buffer;
    const config = { ...(lang && localModel === 'transcribe-stream-2' && { language_hints: [lang] }), ...native,
      audio: { ...record(native?.audio), format: 'pcm_s16le', sample_rate: nativeTranscriptionSampleRate, channels: 1 },
      results: { drafts: true, ignore_timestamps: false, diarize: false, tag_audio_events: false },
    };
    return { name: 'Fish Audio', url, subprotocols: ['bearer', secret], waitsForReady: true,
      decode(data) {
        if (!(data instanceof ArrayBuffer) || data.byteLength > 1024 * 1024) throw new Error('Invalid Fish Audio frame');
        return unpack(data, { maxBinLength: 1024 * 1024, maxStrLength: 1024 * 1024, maxArrayLength: 8192, maxMapLength: 256 });
      },
      open: send => send(frame({ type: 'config', ...config })),
      audio: (bytes, send) => send(frame({ type: 'audio', data: new Uint8Array(bytes) })),
      end: send => send(frame({ type: 'audio_done' })),
      receive(event, _send, stopping) {
        if (event.type === 'session_started') {
          if (record(event.config).model !== localModel) throw new Error('Unexpected Fish Audio model');
          return 'ready';
        }
        if (event.type === 'error' && (event.recoverable !== true || event.error_type === 'server_restarting'))
          throw new Error('Fish Audio rejected the microphone session');
        const transcript = (): Transcript => ({ text, segments: [...segments], language: detected });
        if (event.type === 'draft') {
          const partial = readText(event.text).trim();
          if (turns) turns.preview(partial);
          else update(transcript(), partial);
        } else if (event.type === 'committed') {
          const next = readText(event.text).trim();
          if (turns) { turns.preview(''); if (next && !stopping && event.user_turn !== false) turns.turn(next); }
          else {
            if (next) text = append(text, text ? ` ${next}` : next);
            if (typeof event.language_code === 'string') detected = event.language_code;
            for (const raw of Array.isArray(event.words) ? event.words : []) {
              const word = record(raw), start = milliseconds(word.start_ms), end = milliseconds(word.end_ms);
              if (start !== undefined && end !== undefined && end >= start && segments.length < 100_000)
                segments.push({ text: readText(word.text), startSecond: start / 1000, endSecond: end / 1000 });
            }
            update(transcript(), '');
          }
        } else if (event.type === 'session_done') {
          if (!stopping) throw new Error('Fish Audio ended before microphone stop');
          return 'done';
        }
      },
    };
  }
  if (provider === 'deepl' || provider === 'palabraai') return translatedTranscriptionProtocol(credential, model, lang, callbacks);
  if (lang && !/^[a-z]{2}$/.test(lang)) throw new Error('Use a two-letter transcription language code.');

  if (provider === 'elevenlabs') {
    const target = new URL(url);
    target.searchParams.set('token', secret);
    target.searchParams.set('audio_format', 'pcm_16000');
    target.searchParams.set('commit_strategy', turns ? 'vad' : 'manual');
    if (lang && lang !== 'auto') target.searchParams.set('language_code', lang);
    let text = '', received = 0;
    const segments = new Set<string | number>();
    const errors = new Set(['error', 'auth_error', 'quota_exceeded', 'throttled', 'unaccepted_terms', 'rate_limited',
      'queue_overflow', 'resource_exhausted', 'session_time_limit_exceeded', 'input_error', 'invalid_request',
      'chunk_size_exceeded', 'transcriber_error']);
    function chunk(bytes: ArrayBuffer, commit: boolean) {
      return { message_type: 'input_audio_chunk', audio_base_64: btoa(String.fromCharCode(...new Uint8Array(bytes))),
        sample_rate: nativeTranscriptionSampleRate, commit };
    }
    return { name: 'ElevenLabs', url: target.href, waitsForReady: true,
      audio(bytes, send) {
        received += bytes.byteLength;
        send(chunk(bytes, false));
      },
      end(send) {
        if (!received || turns) return true;
        // Scribe requires at least ~300 ms of uncommitted audio. Pad short utterances only.
        send(chunk(new ArrayBuffer(Math.max(2, 11200 - received)), true));
      },
      receive(event, _send, stopping) {
        const type = event.message_type;
        if (type === 'session_started') return 'ready';
        if (type === 'partial_transcript') {
          const partial = readText(event.text).trim();
          if (turns) turns.preview(partial);
          else update({ text, segments: [] }, partial);
        } else if (type === 'committed_transcript') {
          const id = event.segment_index ?? event.id;
          if (typeof id === 'string' || typeof id === 'number') {
            if (segments.has(id)) return;
            segments.add(id);
          }
          const next = readText(event.text).trim();
          if (turns) { turns.preview(''); if (next && !stopping) turns.turn(next); }
          else {
            if (next) text = append(text, text ? ` ${next}` : next);
            update({ text, segments: [] }, '');
          }
          if (stopping) return 'done';
        } else if (type === 'insufficient_audio_activity' && stopping) {
          update({ text, segments: [] }, '');
          return 'done';
        } else if (typeof type === 'string' && (errors.has(type) || stopping && type === 'commit_throttled')) {
          // Warnings, predictions and auxiliary metadata are not fatal or a confirmed turn.
          throw new Error('Scribe rejected the microphone session');
        }
      },
    };
  }

  if (provider === 'soniox') {
    let text = '', turn = '', finalAudioMs: number | undefined, totalAudioMs: number | undefined;
    let sequence = 0;
    return { name: 'Soniox', url, subprotocols: ['soniox-api-key', secret],
      open: send => send({ ...(lang && lang !== 'auto' && { language_hints: [lang] }), ...native, model: localModel,
        audio_format: 'pcm_s16le', sample_rate: nativeTranscriptionSampleRate, num_channels: 1, enable_endpoint_detection: true }),
      audio: (bytes, send) => send(bytes), end: send => send(''),
      receive(event, _send, stopping) {
        if (event.error_code != null || event.error_type) throw new Error('Soniox rejected the microphone session');
        if (!Array.isArray(event.tokens) && event.finished !== true) return;
        if (typeof event.seq === 'number' && Number.isSafeInteger(event.seq)) {
          if (event.seq <= sequence) return;
          sequence = event.seq;
        }
        let partial = '';
        for (const raw of Array.isArray(event.tokens) ? event.tokens : []) {
          const token = record(raw);
          const value = readText(token.text);
          if (value === '<end>' || value === '<fin>') {
            if (value === '<end>' && token.is_final === true && turns) {
              const next = turn.trim();
              turn = '';
              if (!stopping && next) turns.turn(next);
            }
          } else if (token.is_final === true) {
            if (turns) turn = append(turn, value);
            else text = append(text, value);
          } else partial = append(partial, value);
        }
        finalAudioMs = milliseconds(event.final_audio_proc_ms) ?? finalAudioMs;
        totalAudioMs = milliseconds(event.total_audio_proc_ms) ?? totalAudioMs;
        if (event.finished === true && !stopping) throw new Error('Soniox ended before microphone stop');
        if (turns) turns.preview((turn + partial).trim());
        else update({ text: text.trim(), segments: [], ...(finalAudioMs !== undefined || totalAudioMs !== undefined
          ? { realtimeUsage: { source: 'browser', finalAudioMs, totalAudioMs } } : {}) }, event.finished === true ? '' : partial.trim());
        if (event.finished === true) return 'done';
      },
    };
  }

  const audioFormat = { encoding: 'pcm_s16le', sample_rate: nativeTranscriptionSampleRate };
  const delay = 480;
  let created = false, configured = false, partial = '';
  return { name: 'Mistral', url, subprotocols: ['realtime', secret], waitsForReady: true,
    audio: (bytes, send) => send({ type: 'input_audio.append', audio: btoa(String.fromCharCode(...new Uint8Array(bytes))) }),
    end: send => send({ type: 'input_audio.end' }),
    receive(event, send, stopping) {
      if (event.type === 'error') throw new Error('Mistral rejected the microphone session');
      if (event.type === 'session.created' && !created) {
        created = true;
        send({ type: 'session.update', session: { ...native, audio_format: audioFormat, target_streaming_delay_ms: delay, ...(lang && { language: lang }) } });
      } else if (event.type === 'session.updated' && created && !configured) {
        const session = record(event.session), format = record(session.audio_format);
        if (format.encoding !== audioFormat.encoding || format.sample_rate !== audioFormat.sample_rate || session.target_streaming_delay_ms !== delay)
          throw new Error('Mistral returned incompatible session settings');
        configured = true;
        return 'ready';
      } else if (event.type === 'transcription.text.delta' && configured) {
        partial = append(partial, readText(event.text));
        update({ text: '', segments: [] }, partial);
      } else if (event.type === 'transcription.done') {
        if (!stopping || !configured) throw new Error('Mistral ended before microphone stop');
        update({ text: readText(event.text).trim(), segments: [] }, '');
        return 'done';
      }
    },
  };
}
