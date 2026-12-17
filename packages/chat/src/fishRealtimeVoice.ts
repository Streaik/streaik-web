import { GatewayError } from '@streaik/gateway';
import type { Gateway } from '@streaik/gateway';
import { capturePcm } from './liveTranscription.ts';
import { getMicrophone, stopTracks } from './microphone.ts';
import { providerVoiceRows } from './providerVoiceRows.ts';
import { voicePlayback } from './socketVoiceAudio.ts';
import type { VoiceCall, VoiceCallbacks, VoiceSession } from './voiceConversation.ts';

type Wire = Record<string, unknown>;
type Tool = { name: string; description?: string; parameters: object };
type Setup = { instructions?: string; native?: unknown; tools: readonly Tool[]; execute(call: VoiceCall, signal: AbortSignal): Promise<unknown> };
const object = (value: unknown): Wire => value && typeof value === 'object' && !Array.isArray(value) ? value as Wire : {};
const format = { type: 'audio/pcm', rate: 24000 } as const;

export function fishRealtimeSession(settings: Setup) {
  const { model: _model, ...native } = object(settings.native), audio = object(native.audio);
  return { ...(settings.instructions && { instructions: settings.instructions }), ...native, type: 'realtime',
    tools: settings.tools.map(tool => ({ ...tool, type: 'function' })),
    audio: { input: { transcription: {}, ...object(audio.input), format }, output: { ...object(audio.output), format } },
  };
}

export async function startFishRealtimeVoice(gateway: Gateway, settings: Setup, signal: AbortSignal, events: VoiceCallbacks): Promise<VoiceSession> {
  signal.throwIfAborted();
  const context = new AudioContext();
  const resumed = context.resume(); void resumed.catch(() => {});
  const playback = voicePlayback(context, format);
  const lifetime = new AbortController();
  const running = lifetime.signal, startup = AbortSignal.any([running, AbortSignal.timeout(30_000)]);
  const publish = providerVoiceRows(events);
  const allowed = new Set(settings.tools.map(tool => tool.name));
  const seen = new Set<string>();
  const transcripts = new Map<string, string>();
  const session = fishRealtimeSession(settings);
  let socket: WebSocket | undefined, stream: MediaStream | undefined, capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let suppress = false, interrupt = true, created = false, ready = false;
  const failed = () => new GatewayError('Fish Audio could not start or maintain the realtime voice session.');
  const abort = () => close();
  function close(error?: Error) {
    if (running.aborted) return;
    lifetime.abort(error);
    signal.removeEventListener('abort', abort);
    capture?.close(); if (stream) stopTracks(stream);
    if (socket) { socket.onmessage = socket.onerror = socket.onclose = null; socket.close(); }
    playback.interrupt(); void context.close().catch(() => {});
    if (error) events.failure(error); else events.closed();
  }
  function send(value: Wire) {
    const data = JSON.stringify(value);
    if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 256_000 || data.length > 128_000) throw failed();
    socket.send(data);
  }
  async function tool(event: Wire) {
    const { call_id: id, name, arguments: args } = event;
    if (typeof id !== 'string' || !id || id.length > 256 || seen.has(id)) return;
    if (seen.size >= 256) throw failed();
    seen.add(id);
    let output: string;
    try {
      if (typeof name !== 'string' || !allowed.has(name) || typeof args !== 'string') throw new Error();
      const input = JSON.parse(args || '{}');
      const callSignal = AbortSignal.any([running, AbortSignal.timeout(110_000)]);
      const value = await settings.execute({ id, name, input }, callSignal);
      callSignal.throwIfAborted();
      output = JSON.stringify(value ?? null);
      if (new TextEncoder().encode(output).length > 48_000) throw new Error();
    } catch { output = '{"isError":true,"message":"Tool failed or is unavailable."}'; }
    if (!running.aborted) send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output } });
  }

  signal.addEventListener('abort', abort, { once: true });
  try {
    stream = await getMicrophone(startup);
    const credential = await gateway.fishRealtimeCredential(startup);
    startup.throwIfAborted();
    const target = socket = new WebSocket(credential.url, credential.protocols);
    await new Promise<void>((resolve, reject) => {
      const cancel = () => reject(startup.reason);
      startup.addEventListener('abort', cancel, { once: true });
      target.onerror = () => close(failed());
      target.onclose = event => close(ready && event.code === 1000 ? undefined : failed());
      target.onmessage = ({ data }) => {
        try {
          if (typeof data !== 'string' || data.length > 240 * 1024) throw failed();
          const event = object(JSON.parse(data)), kind = event.type;
          if (kind === 'error') throw failed();
          if (kind === 'session.created' && !created) { created = true; send({ type: 'session.update', session }); return; }
          if (kind === 'session.updated' && created && !ready) {
            interrupt = object(object(object(object(event.session).audio).input).turn_detection).interrupt_response !== false;
            ready = true; startup.removeEventListener('abort', cancel); resolve(); return;
          }
          if (!ready || running.aborted) return;
          if (kind === 'input_audio_buffer.speech_started' && interrupt) { playback.interrupt(); suppress = true; }
          else if (kind === 'response.created') suppress = false;
          else if (kind === 'response.output_audio.delta' && !suppress && typeof event.delta === 'string') playback.play(event.delta);
          else if (kind === 'conversation.item.input_audio_transcription.completed' && typeof event.item_id === 'string' && typeof event.transcript === 'string')
            publish('user', event.item_id, event.transcript, true);
          else if (typeof event.item_id === 'string' && (kind === 'response.output_audio_transcript.delta' || kind === 'response.output_text.delta') && typeof event.delta === 'string') {
            const text = ((transcripts.get(event.item_id) ?? '') + event.delta).slice(0, 32_000);
            if (!suppress) { transcripts.set(event.item_id, text); publish('assistant', event.item_id, text, false); }
          } else if (typeof event.item_id === 'string' && (kind === 'response.output_audio_transcript.done' || kind === 'response.output_text.done')) {
            const text = event.transcript ?? event.text;
            if (!suppress && typeof text === 'string') publish('assistant', event.item_id, text, true);
            transcripts.delete(event.item_id);
          } else if (kind === 'response.done') transcripts.clear();
          else if (kind === 'response.function_call_arguments.done') void tool(event).catch(() => close(failed()));
        } catch { close(failed()); }
      };
      if (startup.aborted) cancel();
    });
    await resumed;
    capture = await capturePcm(stream, 24000, running, startup, bytes => {
      try { send({ type: 'input_audio_buffer.append', audio: btoa(String.fromCharCode(...new Uint8Array(bytes))) }); } catch { close(failed()); }
    });
    startup.throwIfAborted();
    return {
      stop: () => close(), comment() {}, toolResult() {}, continueTools() {},
      manualTurn() { send({ type: 'input_audio_buffer.commit' }); send({ type: 'response.create' }); },
      setMuted(value) { stream?.getAudioTracks().forEach(track => { track.enabled = !value; }); },
      interrupt() { playback.interrupt(); suppress = true; send({ type: 'response.cancel' }); },
      sendText(value) {
        if (!value.trim() || value.length > 16_000) throw new Error('Enter between 1 and 16,000 characters for a Fish Audio voice turn.');
        send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: value }] } });
        send({ type: 'response.create' }); publish('user', crypto.randomUUID(), value, true);
      },
    };
  } catch (error) {
    const cause = signal.aborted ? undefined : error instanceof GatewayError || error instanceof DOMException && error.name === 'NotAllowedError' ? error : failed();
    close(cause); throw cause ?? signal.reason;
  }
}
