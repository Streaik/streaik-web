import { giggyProtocols, giggyUuid } from '@streaik/gateway';
import type { Transcript, TranscriptionConfig } from '@streaik/gateway';
import type { NativeTranscriptionProtocol } from './nativeSocketTranscription';

const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const invalid = () => new Error('Invalid Giggy microphone event');

export function giggyTranscription(url: string, token: string, language: string | undefined, settings: TranscriptionConfig | undefined,
  update: (result: Transcript, partial: string) => void): NativeTranscriptionProtocol {
  const native = settings ?? {};
  const selected = native.language ?? language;
  if (selected !== undefined && (typeof selected !== 'string' || !/^(?:autodetect|[a-z]{2,3})$/.test(selected))) throw new Error('Invalid Giggy transcription language');
  const options = { endpointing: 'external', ...object(native.options) };
  let generation: string | undefined, attempt = 0, sequence = -1, sent = 0, bytes = 0, acknowledged = false;
  let final: string | undefined;
  return {
    name: 'Giggy', url, subprotocols: giggyProtocols(token), waitsForReady: true, frameSamples: 320,
    open(send) { send({ type: 'start', format: 'raw', encoding: 'LINEAR16', sampleRateHz: 16000, interimResults: true, options,
      ...(selected && { language: selected }), ...(native.privacy && { privacy: native.privacy }) }); },
    audio(frame, send) {
      if (!attempt || !frame.byteLength || frame.byteLength % 2 || frame.byteLength > 32000) throw invalid();
      bytes += frame.byteLength;
      sent++;
      send(frame);
    },
    end(send) { send({ type: 'stop' }); },
    receive(packet, _send, stopping) {
      const { type } = packet;
      const nested = object(packet.generation);
      if (type === 'error' || packet.error) throw invalid();
      if (type === 'generation_created') {
        const id = packet.generation_uuid ?? nested.generation_uuid;
        if (generation || typeof id !== 'string' || !giggyUuid.test(id)) throw invalid();
        generation = id;
      } else if (type === 'ready') {
        if (!generation || packet.generation_uuid !== generation || attempt || packet.sampleRateHz !== 16000 ||
            typeof packet.attempt !== 'number' || !Number.isSafeInteger(packet.attempt) || packet.attempt < 1) throw invalid();
        attempt = packet.attempt;
        return 'ready';
      } else if (type === 'input_complete') {
        if (!generation || packet.generation_uuid !== generation || !attempt || !stopping || acknowledged || packet.sequence !== sent) throw invalid();
        acknowledged = true;
      } else if (type === 'transcription') {
        const text = object(Array.isArray(packet.alternatives) ? packet.alternatives[0] : undefined).transcript;
        if (!generation || packet.generation_uuid !== generation || !attempt || packet.attempt !== attempt || packet.replace !== true ||
            typeof text !== 'string' || text.length > 2_000_000 || typeof packet.sequence !== 'number' || !Number.isSafeInteger(packet.sequence) ||
            packet.sequence <= sequence || typeof packet.is_final !== 'boolean' || final !== undefined) throw invalid();
        sequence = packet.sequence;
        if (packet.is_final) {
          if (!stopping || !acknowledged) throw invalid();
          final = text;
        } else update({ text: '', segments: [] }, text);
      } else if (type === 'generation_updated') {
        if (!generation || packet.generation_uuid !== generation) throw invalid();
        const status = packet.status ?? nested.status;
        if (status === 'failed' || status === 'cancelled' || status === 'admission_failed') throw invalid();
        if (status === 'completed') {
          if (!acknowledged || final === undefined) throw invalid();
          const duration = Math.ceil(bytes / 32);
          const credits = nested.credits_deducted;
          const reported = typeof credits === 'number' && Number.isSafeInteger(credits) && credits >= 0 && nested.credit_refund_issued !== true;
          update({ text: final, segments: [], durationInSeconds: duration / 1000,
            providerMetadata: { giggy: { generation_uuid: generation, audio_duration_ms: duration, ...(reported && { credits_deducted: credits }) } },
            realtimeUsage: { source: 'browser', finalAudioMs: duration } }, '');
          return 'done';
        }
      } else if (type !== 'credits_low' && type !== 'credits_exhausted') throw invalid();
    },
  };
}
