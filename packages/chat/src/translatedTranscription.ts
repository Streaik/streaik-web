import { deepLTargetLanguage } from '@streaik/gateway';
import type { NativeSocketTranscriptionCredential, Transcript, TranscriptSegment } from '@streaik/gateway';
import type { TranscriptionTurns } from './chatTranscriptionTurns.ts';
import type { NativeTranscriptionProtocol } from './nativeSocketTranscription.ts';

const record = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : {};
function segment(value: unknown, scale: number): TranscriptSegment {
  const { text, start_time, end_time } = record(value);
  if (typeof text !== 'string' || text.length > 128_000 || typeof start_time !== 'number' || typeof end_time !== 'number' ||
      !Number.isFinite(start_time) || !Number.isFinite(end_time) || start_time < 0 || end_time < start_time)
    throw new Error('Invalid transcription segment');
  return { text, startSecond: start_time / scale, endSecond: end_time / scale };
}

export function translatedTranscriptionProtocol(credential: NativeSocketTranscriptionCredential, model: string, language: string | undefined,
  { update, turns }: { update: (result: Transcript, partial: string) => void; turns?: TranscriptionTurns }): NativeTranscriptionProtocol {
  const deepL = credential.provider === 'deepl';
  const targetLanguage = deepL ? deepLTargetLanguage(model) : undefined;
  const url = new URL(credential.url);
  url.searchParams.set('token', credential.secret);
  if (!deepL) {
    if (language && !/^(auto|ar|de|en|es|fr|hi|it|ja|ko|nl|pt|ru|zh)$/.test(language)) throw new Error('Unsupported PalabraAI transcription language.');
    url.searchParams.set('language', language || 'auto');
    url.searchParams.set('format', 'pcm_s16le');
    url.searchParams.set('sample_rate', '16000');
  }
  const segments: TranscriptSegment[] = [];
  const seen = new Set<string>();
  let text = '', turnText = '', detectedLanguage = targetLanguage, pending = new Uint8Array(0);
  let usage: Transcript['realtimeUsage'];
  const chunkSize = deepL ? 3200 : 10240;
  const sendAudio = (bytes: Uint8Array<ArrayBuffer>, send: Parameters<NativeTranscriptionProtocol['end']>[0]) => {
    if (deepL) send({ source_media_chunk: { data: btoa(String.fromCharCode(...bytes)) } });
    else send(bytes.buffer);
  };
  const commit = (id: string, next: TranscriptSegment) => {
    if (seen.has(id) || !next.text.trim()) return false;
    if (seen.size >= 20_000 || text.length + next.text.length > 2_000_000) throw new Error('Transcription limit exceeded');
    seen.add(id);
    text += deepL ? next.text : `${text ? ' ' : ''}${next.text}`;
    segments.push(next);
    return true;
  };
  const emit = (partial: string, confirmed: string, stopping: boolean) => {
    if (turns) {
      if (deepL) turnText += confirmed;
      else turnText = confirmed;
      const next = partial ? '' : turnText.trim();
      if (!partial) turnText = '';
      turns.preview((turnText + partial).trim());
      if (next && !stopping) turns.turn(next);
    } else update({ text, segments: segments.slice(), language: detectedLanguage, realtimeUsage: usage }, partial);
  };
  return { name: deepL ? 'DeepL' : 'PalabraAI', url: url.href,
    audio(bytes, send) {
      const joined = new Uint8Array(pending.length + bytes.byteLength);
      joined.set(pending); joined.set(new Uint8Array(bytes), pending.length);
      let offset = 0;
      for (; offset + chunkSize <= joined.length; offset += chunkSize) sendAudio(joined.slice(offset, offset + chunkSize), send);
      pending = joined.slice(offset);
    },
    end(send) {
      if (pending.length) sendAudio(pending, send);
      pending = new Uint8Array(0);
      send(deepL ? { end_of_source_media: {} } : new ArrayBuffer(0));
    },
    receive(packet, _send, stopping) {
      if (packet.error || packet.message_type === 'error') throw new Error('Transcription failed');
      if (deepL) {
        const raw = targetLanguage ? packet.target_transcript_update : packet.source_transcript_update;
        if (raw) {
          const { language, concluded, tentative } = record(raw);
          if (!targetLanguage || (typeof language === 'string' && language.toLowerCase() === targetLanguage)) {
            if (!Array.isArray(concluded) || !Array.isArray(tentative) || concluded.length + tentative.length > 2048) throw new Error('Invalid DeepL update');
            let confirmed = '';
            for (const rawSegment of concluded) {
              const next = segment(rawSegment, 1000);
              if (!targetLanguage && typeof record(rawSegment).language === 'string') detectedLanguage = String(record(rawSegment).language);
              if (commit(JSON.stringify([next.startSecond, next.endSecond, next.text]), next)) confirmed += next.text;
            }
            emit(tentative.map(value => segment(value, 1000).text).join(''), confirmed, stopping);
          }
        }
        if (packet.end_of_stream) { if (!stopping) throw new Error('Unexpected end of DeepL stream'); return 'done'; }
        return;
      }
      if (packet.message_type === 'stream_finished') {
        if (!stopping) throw new Error('Unexpected end of PalabraAI stream');
        const ms = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
        usage = { source: 'browser', finalAudioMs: ms(packet.final_audio_proc_ms), totalAudioMs: ms(packet.total_audio_proc_ms) };
        emit('', '', true);
        return 'done';
      }
      if (packet.message_type !== 'transcription') return;
      const id = packet.transcription_id;
      if (typeof id !== 'string' || !id || id.length > 256 || typeof packet.is_eos !== 'boolean') throw new Error('Invalid PalabraAI update');
      const next = segment(packet.segment, 1);
      if (typeof packet.language === 'string') detectedLanguage = packet.language;
      if (packet.is_eos) {
        next.text = next.text.replace(/<fin>$/, '').trim();
        if (commit(id, next)) emit('', next.text, stopping);
      } else if (!seen.has(id)) emit(next.text, '', stopping);
    },
  };
}
