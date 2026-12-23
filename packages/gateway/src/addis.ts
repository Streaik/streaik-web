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

type AddisEvent = Record<string, unknown> & { type: string };
type AddisTicket = ReturnType<typeof addisTicket>;
type AddisSocketOptions = {
  name: string;
  frameLimit: number;
  queueLimit: number;
  receive(event: AddisEvent): 'ready' | 'done' | 'ignore' | void;
  cancel?: (send: (event: AddisEvent) => void) => void;
};

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

async function openAddisSocket(ticket: AddisTicket, signal: AbortSignal, options: AddisSocketOptions) {
  signal.throwIfAborted();
  const socket = new WebSocket(ticket.websocketUrl);
  const problem = (detail: string) => new GatewayError(`${options.name} ${detail}`);
  const queue: { event: AddisEvent; size: number }[] = [];
  let queued = 0, ended = false, admitted = false, reading = false;
  let failure: unknown, wake: (() => void) | undefined, admit!: () => void, reject!: (error: unknown) => void;
  const ready = new Promise<void>((resolve, fail) => { admit = resolve; reject = fail; });
  const timer = setTimeout(() => stop(problem('authentication timed out.')), 10_000);

  function send(data: AddisEvent | Uint8Array<ArrayBuffer>) {
    if (ended || socket.readyState !== WebSocket.OPEN) throw problem('socket is not open.');
    socket.send(data instanceof Uint8Array ? data : JSON.stringify(data));
  }
  function open() {
    try { send({ type: 'session.authenticate', token: ticket.token }); }
    catch { stop(problem('could not authenticate.')); }
  }
  function message({ data }: MessageEvent) {
    try {
      if (typeof data !== 'string' || data.length > options.frameLimit) throw problem('returned an invalid or oversized event.');
      const event = object(JSON.parse(data));
      if (!event || typeof event.type !== 'string') throw problem('returned an invalid event.');
      if (!admitted && event.type === 'error') throw problem('rejected the session.');
      const state = options.receive(event as AddisEvent);
      if (state === 'ignore') return;
      if (queue.length >= 512 || queued + data.length > options.queueLimit) throw problem('event consumer cannot keep up.');
      queue.push({ event: event as AddisEvent, size: data.length });
      queued += data.length;
      if (state === 'ready' || state === 'done') {
        admitted = true;
        clearTimeout(timer);
        admit();
      }
      if (state === 'done') stop();
      else wake?.();
    } catch (error) { stop(error instanceof GatewayError ? error : problem('returned an invalid event.')); }
  }
  function disconnected() { stop(problem('disconnected before completion.')); }
  function abort() {
    try { options.cancel?.(send); } catch { /* The socket is already closing. */ }
    stop(signal.reason);
  }
  function stop(error?: unknown) {
    if (ended) return;
    ended = true;
    failure = error;
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    socket.removeEventListener('open', open);
    socket.removeEventListener('message', message);
    socket.removeEventListener('close', disconnected);
    socket.removeEventListener('error', disconnected);
    if (error !== undefined) { queue.length = 0; reject(error); }
    wake?.();
    if (socket.readyState < WebSocket.CLOSING) socket.close(1000);
  }
  socket.addEventListener('open', open, { once: true });
  socket.addEventListener('message', message);
  socket.addEventListener('close', disconnected);
  socket.addEventListener('error', disconnected);
  signal.addEventListener('abort', abort, { once: true });
  await ready;
  signal.throwIfAborted();
  return {
    send, close: () => stop(), get bufferedAmount() { return socket.bufferedAmount; },
    async *[Symbol.asyncIterator]() {
      if (reading) throw problem('requires a single event consumer.');
      reading = true;
      try {
        while (true) {
          if (failure !== undefined) throw failure;
          const item = queue.shift();
          if (item) { queued -= item.size; yield item.event; }
          else if (ended) return;
          else { await new Promise<void>(resolve => { wake = resolve; }); wake = undefined; }
        }
      } finally { reading = false; }
    },
  };
}

export type AddisScribeLanguage = 'am' | 'om' | 'ti' | 'sw' | 'ha' | 'sid' | 'wal' | 'en' | 'fr';
export type AddisScribeSession = AddisTicket & {
  requestId: string; language: AddisScribeLanguage; backend: 'standard' | 'turbo'; chunk: '320ms' | '1120ms'; maxAudioSeconds: number;
};

export async function connectAddisScribe(session: AddisScribeSession, signal: AbortSignal) {
  signal.throwIfAborted();
  const ticket = addisTicket({ ...session, url: session.websocketUrl }, addisScribeSocket);
  const unconfirmed = () => new GatewayError(`Addis Scribe did not confirm completion. Recover with request ID ${session.requestId}.`);
  let completion: Record<string, unknown> | null = null;
  let maxAudioSeconds = session.maxAudioSeconds, audioBytes = 0, finishing = false;
  const wire = await openAddisSocket(ticket, signal, { name: 'Addis Scribe', frameLimit: 512 * 1024, queueLimit: 1024 * 1024,
    receive(event) {
      if (event.type === 'session.created') {
        if (event.sample_rate !== 16000 || event.format !== 'pcm_s16le') throw new GatewayError('Addis Scribe returned an unexpected audio format.');
        const limit = event.max_audio_seconds;
        if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) maxAudioSeconds = Math.min(maxAudioSeconds, limit);
        return 'ready';
      }
      if (event.type === 'transcript.completed') {
        const data = object(event.data);
        if (typeof data?.text !== 'string' || object(data.usage)?.settled !== true) throw unconfirmed();
        completion = data;
        return 'done';
      }
      if (event.type === 'error') throw unconfirmed();
      if (event.type !== 'transcript.partial' || typeof event.text !== 'string') return 'ignore';
    },
  });
  return {
    get completion() { return completion; },
    sendAudio(audio: Uint8Array<ArrayBuffer>) {
      if (finishing || completion) throw new GatewayError('Addis Scribe is not accepting audio.');
      if (!audio.byteLength || audio.byteLength % 2 || audio.byteLength > 64_000 || audioBytes + audio.byteLength > maxAudioSeconds * 32_000)
        throw new GatewayError('Addis Scribe exceeded its PCM16 audio limit.');
      if (wire.bufferedAmount > 256_000) throw unconfirmed();
      wire.send(audio);
      audioBytes += audio.byteLength;
    },
    finish() {
      if (finishing || completion) return;
      finishing = true;
      wire.send({ type: 'audio.finish' });
    },
    close: wire.close,
    async *[Symbol.asyncIterator]() {
      yield* wire;
      if (!completion) throw unconfirmed();
    },
  };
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
  const liveSignal = AbortSignal.any([signal, AbortSignal.timeout(620_000)]);
  let connection: Awaited<ReturnType<typeof openAddisSocket>> | undefined;
  let decoder: AudioContext | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let submitted = false;
  try {
    connection = await openAddisSocket(ticket, liveSignal, { name: 'Addis Voices 2', frameLimit: 3 * 1024 * 1024, queueLimit: 8 * 1024 * 1024,
      cancel: send => { if (submitted) send({ type: 'speech.cancel' }); },
      receive(event) {
        if (!submitted && event.type === 'session.created') {
          if (event.audio_format !== 'mp3') throw new GatewayError('Addis Voices 2 returned an unexpected audio format.');
          return 'ready';
        }
        if (event.type === 'error' && (!event.request_id || event.request_id === requestId)) throw new GatewayError('Addis Voices 2 rejected the turn.');
        if (!submitted || event.request_id !== requestId) return 'ignore';
        if (event.type === 'speech.completed' || event.type === 'speech.cancelled') return 'done';
        if (event.type !== 'audio.delta') return 'ignore';
      },
    });
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    submitted = true;
    connection.send({ type: 'speech.create', text, request_id: requestId });
    heartbeat = setInterval(() => { try { connection?.send({ type: 'ping' }); } catch { /* The iterator handles disconnects. */ } }, 25_000);
    let completion: Record<string, unknown> | undefined;
    let terminal: AddisEvent | undefined;
    for await (const event of connection) {
      liveSignal.throwIfAborted();
      if (event.type === 'speech.completed') {
        completion = object(event.data);
        terminal = event;
        if (event.idempotent_replay === true && !size && recover && typeof completion?.id === 'string')
          return await recover(completion.id, requestId, liveSignal);
        break;
      }
      if (event.type === 'speech.cancelled') throw new GatewayError('Addis Voices 2 cancelled delivery.');
      if (event.type !== 'audio.delta') continue;
      if (event.format !== 'mp3' || typeof event.audio !== 'string') throw new GatewayError('Addis Voices 2 returned invalid MP3 audio.');
      const bytes = Uint8Array.from(atob(event.audio), char => char.charCodeAt(0));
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
          if (!liveSignal.aborted) onPcm(pcm, decoded.sampleRate);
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
    connection?.close();
    if (decoder) void decoder.close().catch(() => {});
  }
}
