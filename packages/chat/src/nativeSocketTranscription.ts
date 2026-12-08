import type { NativeSocketTranscriptionCredential, Transcript } from '@streaik/gateway';
import { translatedTranscriptionProtocol } from './translatedTranscription.ts';
import type { TranscriptionTurns } from './chatTranscriptionTurns.ts';

export const nativeTranscriptionSampleRate = 16000;
const textLimit = 2_000_000;
type Packet = Record<string, unknown>;
type Wire = Packet | ArrayBuffer;
type Send = (data: Wire) => void;
type Callbacks = { update: (transcript: Transcript, partial: string) => void; turns?: TranscriptionTurns };
export type NativeTranscriptionProtocol = {
  name: string; url: string; subprotocols?: string[]; waitsForReady?: boolean;
  open?: (send: Send) => void;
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

export function nativeTranscriptionProtocol(credential: NativeSocketTranscriptionCredential, model: string, language: string | undefined, callbacks: Callbacks): NativeTranscriptionProtocol {
  const { url, secret, provider } = credential;
  const { update, turns } = callbacks;
  const localModel = model.slice(provider.length + 1);
  const lang = language?.trim().toLowerCase();
  if (provider === 'deepl' || provider === 'palabraai') return translatedTranscriptionProtocol(credential, model, lang, callbacks);
  if (lang && !/^[a-z]{2}$/.test(lang)) throw new Error('Use a two-letter transcription language code.');

  if (provider === 'elevenlabs') {
    const target = new URL(url);
    target.searchParams.set('token', secret);
    target.searchParams.set('audio_format', 'pcm_16000');
    target.searchParams.set('commit_strategy', turns ? 'vad' : 'manual');
    if (lang) target.searchParams.set('language_code', lang);
    let text = '', received = 0;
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
        if (!received) return true;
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
        } else if (type === 'committed_transcript' || type === 'committed_transcript_with_timestamps') {
          const next = readText(event.text).trim();
          if (turns) { turns.preview(''); if (next && !stopping) turns.turn(next); }
          else {
            if (next) text = append(text, text ? ` ${next}` : next);
            update({ text, segments: [] }, '');
          }
          if (stopping) return 'done';
        } else if (typeof type === 'string') {
          // ElevenLabs uses the message type for errors (including quota and commit failures).
          throw new Error('Scribe rejected the microphone session');
        }
      },
    };
  }

  if (provider === 'soniox') {
    let text = '', turn = '', finalAudioMs: number | undefined, totalAudioMs: number | undefined;
    return { name: 'Soniox', url,
      open: send => send({ api_key: secret, model: localModel, audio_format: 'pcm_s16le', sample_rate: nativeTranscriptionSampleRate,
        num_channels: 1, enable_endpoint_detection: true, ...(lang && { language_hints: [lang] }) }),
      audio: (bytes, send) => send(bytes), end: send => send(new ArrayBuffer(0)),
      receive(event, _send, stopping) {
        if (event.error_code != null || event.error_type) throw new Error('Soniox rejected the microphone session');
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
        send({ type: 'session.update', session: { audio_format: audioFormat, target_streaming_delay_ms: delay, ...(lang && { language: lang }) } });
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
