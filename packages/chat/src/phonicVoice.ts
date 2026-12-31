import { GatewayError, type Gateway } from '@streaik/gateway';
import { capturePcm } from './liveTranscription';
import { getMicrophone, stopTracks } from './microphone';
import { voicePlayback } from './socketVoiceAudio';
import type { VoiceCall, VoiceCallbacks, VoiceSession } from './voiceConversation';

type Packet = Record<string, unknown>;
type Setup = {
  native?: Packet; instructions?: string; disableTools: boolean;
  tools: { name: string; description?: string; parameters?: unknown }[];
  maxCalls?: number | null; stopTools?: readonly string[];
  preview(text: string): void; notice(text: string): void;
};
const text = (value: unknown) => typeof value === 'string' ? value : '';
const record = (value: unknown): value is Packet => !!value && typeof value === 'object' && !Array.isArray(value);
const failure = () => new GatewayError('Phonic could not complete the voice session.');

export function phonicConfig(model: string, setup: Setup) {
  const [, id, project, name] = model.split('/');
  const fields = ['voice_id', 'default_language', 'audio_speed', 'turn_taking', 'welcome_message', 'intelligence_level',
    'vad_threshold', 'vad_min_speech_duration_ms', 'vad_min_silence_duration_ms', 'min_words_to_interrupt', 'template_variables',
    'boosted_keywords', 'additional_languages', 'multilingual_mode', 'pronunciation_dictionary', 'system_prompt'];
  const settings = Object.fromEntries(fields.filter(key => setup.native?.[key] !== undefined).map(key => [key, setup.native![key]]));
  return { type: 'config', ...(id === 'agents' ? { project: decodeURIComponent(project), agent: decodeURIComponent(name) } : { model: id }),
    ...(setup.instructions && { system_prompt: setup.instructions }), ...settings,
    input_modality: 'speech', output_modality: 'speech', input_format: 'pcm_16000', output_format: 'pcm_24000',
    push_to_talk: setup.native?.push_to_talk === true,
    ...(setup.disableTools || setup.tools.length ? { tools: setup.disableTools ? [] : setup.tools.map(({ name, description, parameters }) => ({
      type: 'custom_websocket', execution_mode: 'sync', tool_call_output_timeout_ms: 180000,
      tool_schema: { type: 'function', function: { name, description: description ?? name, strict: true,
        parameters: parameters ?? { type: 'object', properties: {}, additionalProperties: false } } },
    })) } : {}),
  };
}

export function phonicResume(code: number, reason: string) {
  return code === 1006 || code === 1012 || code === 1001 && reason === 'restarting';
}

export async function startPhonicVoice(gateway: Gateway, model: string, signal: AbortSignal, events: VoiceCallbacks, setup: Setup): Promise<VoiceSession> {
  signal.throwIfAborted();
  const config = phonicConfig(model, setup);
  const context = new AudioContext();
  const playback = voicePlayback(context, { type: 'audio/pcm', rate: 24000 });
  const lifetime = new AbortController(), running = lifetime.signal;
  const startup = AbortSignal.any([signal, running, AbortSignal.timeout(25000)]);
  const ready = Promise.withResolvers<void>();
  const seen = new Set<string>(), enabled = new Set(config.tools?.map(tool => tool.tool_schema.function.name));
  const queue = new Map<string, { call: VoiceCall; row: string; timer: ReturnType<typeof setTimeout> }>();
  const outbox = new Map<string, unknown>();
  let active: string | undefined, calls = 0, accepting = !setup.disableTools;
  let stream: MediaStream | undefined, capture: Awaited<ReturnType<typeof capturePcm>> | undefined, socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined, expiry: ReturnType<typeof setTimeout> | undefined, drain: ReturnType<typeof setTimeout> | undefined;
  let connected = false, ending = false, muted = false, attempts = 0, conversation = '';
  let user = '', assistant = '', userId = crypto.randomUUID(), assistantId = crypto.randomUUID();
  function finish(error?: Error) {
    if (running.aborted) return;
    lifetime.abort(); signal.removeEventListener('abort', stop);
    clearTimeout(retry); clearTimeout(expiry); clearTimeout(drain);
    for (const entry of queue.values()) clearTimeout(entry.timer);
    queue.clear(); outbox.clear();
    capture?.close(); if (stream) stopTracks(stream);
    if (socket) { socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null; socket.close(1000); }
    playback.interrupt(); void context.close().catch(() => {});
    if (error) events.failure(error); else events.closed();
  }
  function stop() { finish(); }
  function send(packet: Packet) {
    if (!socket || socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 128000) throw failure();
    socket.send(JSON.stringify(packet));
  }
  function flush() {
    if (!connected || ending || socket?.readyState !== WebSocket.OPEN) return;
    for (const [id, output] of outbox) {
      send({ type: 'tool_call_output', tool_call_id: id, output });
      outbox.delete(id);
    }
  }
  // The chat approval UI owns one voice message at a time. Never execute from a socket callback.
  function next() {
    if (active || !connected || ending || running.aborted) return;
    const entry = queue.values().next().value;
    if (!entry) return;
    active = entry.call.id;
    events.tools({ id: entry.row, role: 'assistant', parts: [], metadata: { providerMetadata: { phonic: { conversation_id: conversation } } } }, [entry.call]);
  }
  function cancel(id: string) {
    const entry = queue.get(id);
    outbox.delete(id);
    if (!entry) return;
    clearTimeout(entry.timer); queue.delete(id);
    if (active === id) { active = undefined; events.cancelTools?.(entry.row); setTimeout(next, 0); }
  }
  function tool(event: Packet) {
    const id = text(event.tool_call_id), name = text(event.tool_name), input = event.parameters;
    if (!id || seen.has(id)) return;
    seen.add(id);
    if (!accepting || !enabled.has(name) || !record(input) || calls >= (setup.maxCalls ?? Infinity)) {
      outbox.set(id, { error: 'Tool not enabled or invalid input.' }); flush(); return;
    }
    calls++;
    if (setup.stopTools?.includes(name)) accepting = false;
    const timer = setTimeout(() => {
      cancel(id); outbox.set(id, { error: 'Tool timed out.' });
      try { flush(); } catch { finish(failure()); }
    }, 179000);
    queue.set(id, { call: { id, name, input }, row: crypto.randomUUID(), timer }); next();
  }
  function publish(role: 'user' | 'assistant', value: string, info: Packet = {}) {
    events.publish({ id: role === 'user' ? userId : assistantId, role, parts: value.trim() ? [{ type: 'text', text: value }] : [],
      metadata: { providerMetadata: { phonic: { conversation_id: conversation, ...info } } } });
  }
  function receive(event: Packet) {
    if (ending) return;
    switch (event.type) {
      case 'conversation_created': conversation ||= text(event.conversation_id); break;
      case 'conversation_reconnected':
        attempts = 0; clearTimeout(expiry); setup.notice(''); flush(); next(); break;
      case 'ready_to_start_conversation':
        if (connected) break;
        connected = true; if (config.push_to_talk) send({ type: muted ? 'mute' : 'unmute' }); ready.resolve(); break;
      case 'user_started_speaking': playback.interrupt(); userId = crypto.randomUUID(); user = ''; setup.preview(''); break;
      case 'input_cancelled': if (user) publish('user', ''); user = ''; break;
      case 'input_text':
        // A final fragment can arrive after user_finished_speaking.
        user += text(event.text); publish('user', user, { language: text(event.language) }); break;
      case 'assistant_started_speaking': assistantId = crypto.randomUUID(); assistant = ''; break;
      case 'audio_chunk': {
        const pcm = Uint8Array.from(atob(text(event.audio)), char => char.charCodeAt(0));
        if (pcm.length % 2) throw failure();
        if (pcm.length) playback.playPcm(pcm, 24000);
        assistant += text(event.text); setup.preview(assistant); break;
      }
      case 'assistant_finished_speaking': publish('assistant', assistant); setup.preview(''); break;
      case 'interrupted_response': playback.interrupt(); assistant = text(event.text); publish('assistant', assistant, { interrupted: true }); setup.preview(''); break;
      case 'tool_call': tool(event); break;
      case 'tool_call_interrupted': case 'tool_call_output_processed': cancel(text(event.tool_call_id)); break;
      case 'warning': setup.notice('Phonic reported a conversation warning.'); break;
      case 'error': throw failure();
      case 'assistant_ended_conversation':
        ending = true; capture?.close(); if (stream) stopTracks(stream);
        drain = setTimeout(stop, playback.remaining() * 1000); break;
    }
  }
  function reconnect() {
    if (running.aborted || ending) return;
    if (!conversation || attempts >= 10) { finish(failure()); return; }
    if (!attempts) expiry = setTimeout(() => finish(failure()), 30000);
    const delay = attempts ? Math.min(500 * 2 ** (attempts - 1), 5000) : 0;
    attempts++; setup.notice('Reconnecting to Phonic…');
    retry = setTimeout(() => { void connect(true).catch(reconnect); }, delay);
  }
  async function connect(resume: boolean) {
    const credential = await gateway.providerVoiceCredential(model, {}, resume ? running : startup);
    running.throwIfAborted();
    if (credential.provider !== 'phonic') throw failure();
    const url = new URL(credential.url);
    url.searchParams.set('session_token', credential.token);
    if (resume) url.searchParams.set('reconnect_conv_id', conversation);
    const ws = socket = new WebSocket(url.href);
    ws.onopen = () => {
      try {
        if (!resume) send(config);
        else { connected = true; ready.resolve(); }
      } catch { finish(failure()); }
    };
    ws.onmessage = ({ data }) => {
      try {
        if (typeof data !== 'string' || data.length > 4000000) throw failure();
        const packet: unknown = JSON.parse(data);
        if (!record(packet)) throw failure();
        receive(packet);
      } catch { finish(failure()); }
    };
    ws.onclose = event => {
      connected = false;
      if (ending || running.aborted) return;
      if (phonicResume(event.code, event.reason)) reconnect();
      else if ([1000, 1001, 4001, 4500, 4505].includes(event.code)) finish();
      else finish(new GatewayError(`Phonic session ended (${event.code}).`));
    };
  }
  signal.addEventListener('abort', stop, { once: true });
  try {
    await context.resume();
    stream = await getMicrophone(startup, { channelCount: 1, echoCancellation: true, noiseSuppression: true });
    await connect(false);
    startup.throwIfAborted();
    await Promise.race([ready.promise, new Promise<never>((_, reject) => startup.addEventListener('abort', () => reject(failure()), { once: true }))]);
    capture = await capturePcm(stream, 16000, running, startup, bytes => {
      if (!connected || ending || socket?.readyState !== WebSocket.OPEN) return;
      try {
        for (let offset = 0; offset < bytes.byteLength; offset += 640) {
          const frame = new Uint8Array(bytes.slice(offset, offset + 640));
          if (muted) frame.fill(0);
          send({ type: 'audio_chunk', audio: btoa(String.fromCharCode(...frame)) });
        }
      } catch { finish(failure()); }
    }, 320);
  } catch { finish(failure()); throw failure(); }
  return {
    stop, manualTurn() {}, comment() {},
    setMuted(value) {
      muted = value;
      if (config.push_to_talk && connected) try { send({ type: value ? 'mute' : 'unmute' }); } catch { finish(failure()); }
    },
    sendText(value) { if (connected && value.trim()) try { send({ type: 'generate_reply', user_message: value }); } catch { finish(failure()); } },
    toolResult(id, value) {
      const entry = queue.get(id);
      if (!entry || active !== id) return;
      clearTimeout(entry.timer); queue.delete(id);
      try {
        const json = JSON.stringify(value ?? null);
        outbox.set(id, json.length <= 16000 ? JSON.parse(json) : { error: 'Tool output exceeds 16000 characters.' });
      } catch { outbox.set(id, { error: 'Invalid tool output.' }); }
      try { flush(); } catch { finish(failure()); }
    },
    continueTools(choice) { if (choice === 'none') accepting = false; active = undefined; setTimeout(next, 0); },
  };
}
