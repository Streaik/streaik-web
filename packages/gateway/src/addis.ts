import type { RealtimeSession, ScribeSession } from 'addisai';
import { GatewayError } from './index.ts';
import type { SpeechRequest, SpeechResponse } from './speech.ts';
import type { SpeechPcm } from './realtimeSpeech.ts';

export const addisVoiceModel = /^addisai\/tts\/(am|om|ti|sw|ha|sid|wal)$/;
export const addisScribeModel = /^addisai\/stt\/(am|om|ti|sw|ha|sid|wal|en|fr)$/;
export const addisVoiceSocket = 'wss://api.addisassistant.com/api/v1/realtime/voice';
export const addisScribeSocket = 'wss://api.addisassistant.com/api/v1/scribe/stream';
const defaults = { am: 'am-hamen', om: 'om-bikila', ti: 'ti-berhane', sw: 'sw-rashid', ha: 'ha-mustapha', sid: 'sid-tigist', wal: 'wal-tona' } as const;
export const addisRequestId = (id: unknown) => id === undefined ? crypto.randomUUID() :
  typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : (() => { throw new GatewayError('Invalid AddisAI request ID.'); })();

export function addisTicket(value: unknown, socket: string) {
  const { token, url, expiresAt } = (value ?? {}) as Record<string, unknown>;
  const now = Date.now() / 1000;
  if (url !== socket || typeof token !== 'string' || !/^[!-~]{1,4096}$/.test(token) || typeof expiresAt !== 'number' ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + 65)
    throw new GatewayError('The gateway returned an invalid or expired AddisAI ticket.');
  return { token, websocketUrl: socket, expiresAt };
}

export async function connectAddisScribe(session: ScribeSession, signal: AbortSignal) {
  const { connectScribe } = await import('addisai');
  signal.throwIfAborted();
  return connectScribe(session, { webSocketFactory: url => {
    const socket = abortableSocket(url, signal);
    return { send: data => socket.send(typeof data === 'string' ? data : Uint8Array.from(data)),
      addEventListener: socket.addEventListener.bind(socket), close: socket.close.bind(socket),
      get bufferedAmount() { return socket.bufferedAmount; } };
  } });
}

function abortableSocket(url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const socket = new WebSocket(url);
  const close = () => socket.close();
  signal.addEventListener('abort', close, { once: true });
  socket.addEventListener('close', () => signal.removeEventListener('abort', close), { once: true });
  return socket;
}

export async function streamAddisSpeech(request: SpeechRequest,
  credential: (signal: AbortSignal, session?: object, tokenOptions?: object) => Promise<unknown>, signal: AbortSignal,
  onPcm?: SpeechPcm, recover?: (clip: string, requestId: string, signal: AbortSignal) => Promise<SpeechResponse>): Promise<SpeechResponse> {
  const language = addisVoiceModel.exec(request.model)?.[1] as keyof typeof defaults;
  const native = request.providerOptions?.addisai ?? {};
  const voice = native.voice_id ?? request.voice ?? defaults[language];
  const text = request.text;
  if (typeof voice !== 'string' || !voice.startsWith(`${language}-`) || !/^[a-z]+-[a-z0-9-]+$/.test(voice) ||
      !text.trim() || Array.from(text).length > 5000 || request.instructions || request.speed !== undefined ||
      request.outputFormat !== undefined && request.outputFormat !== 'mp3' || request.outputSampleRate !== undefined ||
      Object.keys(native).some(key => !['voice_id', 'client_request_id', 'max_audio_seconds', 'max_text_characters'].includes(key)))
    throw new GatewayError('Addis Voices 2 WebSocket speech uses MP3, one matching voice, and up to 5,000 characters.');
  const requestId = addisRequestId(native.client_request_id);
  const maxTextCharacters = typeof native.max_text_characters === 'number' ? native.max_text_characters : 5000;
  const ticket = addisTicket(await credential(AbortSignal.any([signal, AbortSignal.timeout(15_000)]), undefined,
    { voice_id: voice, audio_format: 'mp3', max_text_characters: maxTextCharacters, max_audio_seconds: native.max_audio_seconds }), addisVoiceSocket);
  const { connectRealtime, decodeRealtimeAudio } = await import('addisai');
  const liveSignal = AbortSignal.any([signal, AbortSignal.timeout(620_000)]);
  const session: RealtimeSession = { ...ticket, id: '', language, voiceId: voice, audioFormat: 'mp3', maxTextCharacters, sessionTtlSeconds: 600 };
  let connection: Awaited<ReturnType<typeof connectRealtime>> | undefined;
  let decoder: AudioContext | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let submitted = false;
  const abort = () => { try { connection?.cancel(); } catch { /* Connection already closed. */ } connection?.close(); };
  try {
    connection = await connectRealtime(session, { webSocketFactory: url => abortableSocket(url, liveSignal) });
    liveSignal.throwIfAborted();
    liveSignal.addEventListener('abort', abort, { once: true });
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    submitted = true;
    connection.send({ type: 'speech.create', text, request_id: requestId });
    heartbeat = setInterval(() => { try { connection?.send({ type: 'ping' }); } catch { /* The iterator handles disconnects. */ } }, 25_000);
    let completion: Record<string, unknown> | undefined;
    let terminal: unknown;
    for await (const event of connection) {
      if (event.type === 'error' && (!event.request_id || event.request_id === requestId)) throw new GatewayError('Addis Voices 2 rejected the turn.');
      if (!('request_id' in event) || event.request_id !== requestId) continue;
      if (event.type === 'speech.completed') {
        completion = event.data;
        terminal = event;
        if (event.idempotent_replay && !size && recover && typeof completion.id === 'string')
          return await recover(completion.id, requestId, liveSignal);
        break;
      }
      if (event.type === 'speech.cancelled') throw new GatewayError('Addis Voices 2 cancelled delivery.');
      if (event.type !== 'audio.delta') continue;
      if (event.format !== 'mp3') throw new GatewayError('Addis Voices 2 returned an unexpected audio format.');
      const bytes = Uint8Array.from(decodeRealtimeAudio(event));
      if ((size += bytes.byteLength) > 16 * 1024 * 1024) throw new GatewayError('Addis Voices 2 audio exceeds the limit.');
      chunks.push(bytes);
      if (onPcm && typeof AudioContext !== 'undefined') {
        // Phrases are standalone MP3s. Playback uses the decoder's actual sample rate, not the format name.
        try {
          decoder ??= new AudioContext();
          const decoded = await decoder.decodeAudioData(bytes.slice().buffer);
          const input = decoded.getChannelData(0);
          const pcm = new Uint8Array(input.length * 2), view = new DataView(pcm.buffer);
          for (let i = 0; i < input.length; i++) view.setInt16(i * 2, Math.max(-1, Math.min(1, input[i])) * 32767, true);
          onPcm(pcm, decoded.sampleRate);
        } catch { /* Keep the native MP3 even when this browser cannot preview a phrase. */ }
      }
    }
    liveSignal.throwIfAborted();
    if (!completion || !size) throw new GatewayError('Addis Voices 2 did not deliver audio. Recover the saved clip with the same request ID.');
    return { audio: new Blob(chunks, { type: 'audio/mpeg' }), format: 'mp3', model: request.model, timestamp: new Date().toISOString(), warnings: [],
      speechResponse: { providerMetadata: { addisai: { client_request_id: requestId, response: terminal, usage: completion.usage } } } };
  } catch (error) {
    if (submitted && !signal.aborted) throw Object.assign(new GatewayError(`Addis Voices 2 playback was interrupted. Recover with request ID ${requestId}.`),
      { cause: error, billableSpeechAttempt: true });
    throw error;
  } finally {
    clearInterval(heartbeat);
    liveSignal.removeEventListener('abort', abort);
    connection?.close();
    if (decoder) void decoder.close().catch(() => {});
  }
}
