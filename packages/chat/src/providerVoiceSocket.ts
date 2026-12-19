import { GatewayError } from '@streaik/gateway';
import type { Gateway } from '@streaik/gateway';
import { capturePcm } from './liveTranscription.ts';
import { getMicrophone, stopTracks } from './microphone.ts';
import { providerVoiceRows } from './providerVoiceRows.ts';
import { voicePlayback } from './socketVoiceAudio.ts';
import type { VoiceCallbacks, VoiceCall, VoiceSession } from './voiceConversation.ts';

export type PalabraVoiceSettings = { source?: string; target?: string };
export type VoiceFunction = { name: string; description?: string; parameters: object };
type Settings = { provider: 'palabraai'; languages?: PalabraVoiceSettings }
  | { provider: 'opperai'; instructions?: string; tools: readonly VoiceFunction[]; execute: (call: VoiceCall, signal: AbortSignal) => Promise<unknown> };
type Packet = Record<string, unknown>;
const object = (value: unknown): Packet => value && typeof value === 'object' && !Array.isArray(value) ? value as Packet : {};
const pcm = (sampleRate: number) => ({ format: 'pcm_s16le', sample_rate: sampleRate, channels: 1 });
const b64 = (audio: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(audio)));
const rate = (value: unknown) => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 8000 || value > 48000) throw new Error('Invalid negotiated audio format.');
  return value;
};

export function palabraTranslationTask({ source = 'en', target = 'es' }: PalabraVoiceSettings = {}) {
  if (!/^(?:auto|[a-z]{2,3}(?:[-_][a-z]{2,12})?)$/i.test(source) || !/^[a-z]{2,3}(?:[-_][a-z]{2,12})?$/i.test(target) ||
      source.toLowerCase() === target.toLowerCase() || target.toLowerCase() === 'auto') throw new GatewayError('Choose different source and target language codes for translation.');
  const stream = { type: 'ws', ...pcm(24000) };
  return { message_type: 'set_task', data: { input_stream: { content_type: 'audio', source: stream },
    output_stream: { content_type: 'audio', target: stream }, pipeline: { preprocessing: {},
      transcription: { source_language: source }, translations: [{ target_language: target, speech_generation: {} }] } } };
}

export async function startProviderVoiceSocket(gateway: Gateway, model: string, settings: Settings, signal: AbortSignal, events: VoiceCallbacks): Promise<VoiceSession> {
  signal.throwIfAborted();
  const isTranslation = settings.provider === 'palabraai';
  const label = isTranslation ? 'PalabraAI translation' : 'OpperAI';
  const context = new AudioContext();
  const resumed = context.resume(); void resumed.catch(() => {});
  const playback = voicePlayback(context, { type: 'audio/pcm', rate: 24000 });
  const lifetime = new AbortController(), running = lifetime.signal;
  const startup = AbortSignal.any([running, AbortSignal.timeout(30_000)]);
  const publish = providerVoiceRows(events);
  const allowed = new Set(settings.provider === 'opperai' ? settings.tools.map(tool => tool.name) : []);
  const pending = new Set<string>(), seenCalls = new Set<string>();
  let stream: MediaStream | undefined, socket: WebSocket | undefined, capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined, ready = false, closing = false, terminal = false;
  let pendingAudio = new Uint8Array(0), inputRate = 24000, outputRate = 24000, muted = false, suppressAudio = false;
  let userIndex = 0, assistantIndex = 0, assistantText = '';
  const failure = () => new GatewayError(`${label} could not start or keep the voice session.`);
  const abort = () => finish();
  function finish(error?: Error) {
    if (running.aborted) return;
    lifetime.abort(error);
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    capture?.close();
    if (stream) stopTracks(stream);
    if (socket) { socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null; socket.close(); }
    playback.interrupt();
    if (context.state !== 'closed') void context.close().catch(() => {});
    if (error) events.failure(error); else events.closed();
  }
  function send(data: object) {
    if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 256_000) throw failure();
    const frame = JSON.stringify(data);
    if (frame.length > 256_000) throw failure();
    socket.send(frame);
  }
  function output(text: unknown) {
    if (typeof text !== 'string' || text.length > 1_048_576) throw failure();
    if (!suppressAudio) playback.play(text, `audio/pcm;rate=${outputRate}`);
  }
  function writeVoice(role: 'user' | 'assistant', final: boolean, id: unknown, text: unknown) {
    if (typeof text !== 'string') return;
    const index = role === 'user' ? userIndex : assistantIndex;
    publish(role, typeof id === 'string' && id ? id : String(index), text, final);
    if (final && role === 'user') userIndex++;
    if (final && role === 'assistant') assistantIndex++;
  }
  async function runTool(call: VoiceCall, execute: Extract<Settings, { provider: 'opperai' }>['execute']) {
    const deadline = AbortSignal.any([running, AbortSignal.timeout(60_000)]);
    let result: unknown;
    try {
      result = await execute(call, deadline);
      deadline.throwIfAborted();
      if (result === undefined || new TextEncoder().encode(JSON.stringify(result)).length > 4096) throw new Error('Invalid tool result');
    } catch { result = { isError: true, error: 'Tool failed or returned an invalid result.' }; }
    if (!pending.delete(call.id) || running.aborted) return;
    try { send({ type: 'tool.result', tool_call_id: call.id, tool_result: result }); } catch { finish(failure()); }
  }
  function voiceEvent(event: Packet) {
    const { type } = event;
    if (type === 'audio.delta') { output(event.audio); return; }
    if (type === 'speech.started') { playback.interrupt(); suppressAudio = true; }
    if (type === 'response.started') suppressAudio = false;
    if (type === 'transcript.committed' || type === 'transcript.partial')
      writeVoice('user', type === 'transcript.committed', event.item_id, event.transcript);
    if (type === 'text.delta' && typeof event.delta === 'string' && assistantText.length + event.delta.length <= 128_000) {
      assistantText += event.delta;
      writeVoice('assistant', false, undefined, assistantText);
    }
    if (type === 'response.completed') {
      if (assistantText) writeVoice('assistant', true, undefined, assistantText);
      assistantText = ''; suppressAudio = false;
    }
    if (type === 'tool.call' && settings.provider === 'opperai') {
      const { tool_call_id: call_id, tool_name: name, tool_arguments: args } = event;
      if (typeof call_id !== 'string' || !call_id || call_id.length > 256 || seenCalls.has(call_id)) return;
      if (seenCalls.size >= 4096 || pending.size >= 64) throw failure();
      seenCalls.add(call_id);
      if (typeof name !== 'string' || !allowed.has(name)) {
        send({ type: 'tool.result', tool_call_id: call_id, tool_result: { isError: true, error: 'Tool not enabled.' } }); return;
      }
      let input: unknown;
      try {
        if (typeof args === 'string' && args.length > 65_536) throw new Error('Oversized arguments');
        input = typeof args === 'string' ? JSON.parse(args) : args ?? {};
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid arguments');
      } catch {
        send({ type: 'tool.result', tool_call_id: call_id, tool_result: { isError: true, error: 'Invalid tool arguments.' } }); return;
      }
      pending.add(call_id);
      void runTool({ id: call_id, name, input: object(input) }, settings.execute);
    }
    if (type === 'session.ended' || type === 'session.terminating') finish();
  }

  signal.addEventListener('abort', abort, { once: true });
  try {
    const config = settings.provider === 'opperai' ? { model: model.slice('opperai/'.length), instructions: settings.instructions,
      modalities: ['audio'], turn_detection: { type: 'server_vad' }, input_transcription: true, output_transcription: true,
      ...(settings.tools.length ? { tools: settings.tools.map(({ name, description, parameters }) => ({ name, description, parameters })) } : {}) } : undefined;
    const initial = settings.provider === 'palabraai' ? palabraTranslationTask(settings.languages) : { type: 'session.start', config: {} };
    // Browser permission comes before minting a single-use ticket with a short join window.
    stream = await getMicrophone(startup);
    startup.throwIfAborted();
    const credential = await gateway.providerVoiceCredential(model, isTranslation ? {} : { config, ttl_seconds: 60 }, startup);
    startup.throwIfAborted();
    if (credential.provider === 'fishaudio' || credential.provider !== settings.provider) throw failure();
    const target = new WebSocket(credential.url, credential.provider === 'opperai' ? credential.protocols : undefined);
    socket = target;
    await new Promise<void>((resolve, reject) => {
      const cancel = () => { startup.removeEventListener('abort', cancel); reject(startup.reason); };
      startup.addEventListener('abort', cancel, { once: true });
      const initialized = () => { ready = true; startup.removeEventListener('abort', cancel); resolve(); };
      target.onopen = () => { try { send(initial); } catch { finish(failure()); } };
      target.onerror = () => { if (!terminal) finish(failure()); };
      target.onclose = () => { if (!terminal) finish(failure()); };
      target.onmessage = ({ data }) => {
        if (running.aborted || terminal) return;
        try {
          if (typeof data !== 'string' || data.length > 2_000_000) throw failure();
          const event = object(JSON.parse(data));
          if (event.error || event.type === 'error' || event.message_type === 'error') throw failure();
          if (!isTranslation) {
            if (event.type === 'session.started') {
              if (ready || event.audio_format !== 'pcm16') throw failure();
              inputRate = rate(event.input_sample_rate); outputRate = rate(event.output_sample_rate);
              initialized();
            } else if (ready) voiceEvent(event);
          } else {
            const part = object(typeof event.data === 'string' ? JSON.parse(event.data) : event.data);
            if (event.message_type === 'task_status' && part.command === 'set_task' && part.task_status === 'running' && !ready) initialized();
            if (!ready) return;
            const transcription = object(part.transcription), translation = object(part.translation ?? part.transcription);
            if (event.message_type === 'partial_transcription' || event.message_type === 'validated_transcription')
              writeVoice('user', event.message_type === 'validated_transcription', transcription.id ?? part.transcription_id, transcription.text);
            if (event.message_type === 'translated_transcription') writeVoice('assistant', true, translation.id ?? part.transcription_id, translation.text);
            if (event.message_type === 'output_audio_data') output(part.data);
            if (event.message_type === 'end_of_stream') {
              terminal = true; clearTimeout(timer);
              timer = setTimeout(() => finish(), playback.remaining() * 1000);
            }
          }
        } catch { finish(failure()); }
      };
      if (startup.aborted) cancel();
    });
    await resumed;
    startup.throwIfAborted();
    capture = await capturePcm(stream, inputRate, running, startup, audio => {
      if (running.aborted || muted && !closing) return;
      try {
        if (!isTranslation) { send({ type: 'audio.append', audio: b64(audio) }); return; }
        const joined = new Uint8Array(pendingAudio.length + audio.byteLength);
        joined.set(pendingAudio); joined.set(new Uint8Array(audio), pendingAudio.length);
        let offset = 0;
        for (; offset + 15360 <= joined.length; offset += 15360) send({ message_type: 'input_audio_data', data: { data: b64(joined.slice(offset, offset + 15360).buffer) } });
        pendingAudio = joined.slice(offset);
      } catch { finish(failure()); }
    });
    startup.throwIfAborted();
    return {
      manualTurn() {}, comment() {},
      setMuted(value) { muted = value; stream?.getAudioTracks().forEach(track => { track.enabled = !value; }); },
      ...(isTranslation ? {} : {
        interrupt() {
          if (running.aborted) return;
          suppressAudio = true; playback.interrupt();
          try { send({ type: 'response.cancel' }); } catch { finish(failure()); }
        },
        sendText(text: string) {
          if (!text.trim() || text.length > 16_000 || running.aborted) throw new Error('Enter between 1 and 16,000 characters for an OpperAI voice turn.');
          send({ type: 'text.input', text });
          publish('user', crypto.randomUUID(), text, true);
        },
      }),
      toolResult() {}, continueTools() {},
      stop() {
        if (closing || running.aborted) return;
        closing = true;
        if (!isTranslation || !capture) { finish(); return; }
        void capture.flush().then(() => {
          capture?.close(); if (stream) stopTracks(stream);
          if (running.aborted) return;
          if (pendingAudio.length) send({ message_type: 'input_audio_data', data: { data: b64(pendingAudio.buffer) } });
          pendingAudio = new Uint8Array(0);
          send({ message_type: 'end_task', data: {} });
          timer = setTimeout(() => finish(failure()), 10_000);
        }).catch(() => { if (!running.aborted) finish(failure()); });
      },
    };
  } catch (error) {
    const problem = signal.aborted ? undefined : error instanceof GatewayError || error instanceof DOMException && error.name === 'NotAllowedError' ? error : failure();
    finish(problem); throw problem ?? signal.reason;
  }
}
