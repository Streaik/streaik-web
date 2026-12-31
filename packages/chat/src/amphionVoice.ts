import { GatewayError, type Gateway } from '@streaik/gateway';
import { capturePcm } from './liveTranscription';
import { getMicrophone, stopTracks } from './microphone';
import type { VoiceCallbacks, VoiceSession } from './voiceConversation';

type Frame = Record<string, unknown>;
type Clip = { id: string; generation: number; bytes: number };
type Tool = { name: string; description?: string; parameters: unknown };
type Execute = (id: string, name: string, input: unknown, signal: AbortSignal) => Promise<unknown>;
const failure = () => new GatewayError('4Hz voice session failed or disconnected.');

export function amphionConfig(engine: string, settings: Frame, hello: Frame) {
  const config: Frame = { type: 'configure', engine, scene: 'general', language: 'en', asrLanguage: 'auto', speakerMode: 'plain', vision: false, voiceStart: false };
  for (const key of ['language', 'asrLanguage', 'mode', 'instructions', 'timezone', 'voiceStart', 'backgroundSpeechRejection',
    'speakerMode', 'speakerId', 'voiceMode', 'voiceId']) if (settings[key] != null) config[key] = settings[key];
  const capabilities = hello.capabilities as Frame | undefined;
  if (capabilities?.clientContext === true && typeof settings.context === 'string') config.context = settings.context;
  if (capabilities?.toolNarration && settings.toolNarration) config.toolNarration = settings.toolNarration;
  return config;
}

export async function startAmphion(gateway: Gateway, model: string, signal: AbortSignal, events: VoiceCallbacks, settings: Frame,
  preview: (text: string) => void, tools: Tool[], execute: Execute): Promise<VoiceSession> {
  const lifetime = new AbortController();
  const context = new AudioContext();
  const resumed = context.resume(); void resumed.catch(() => {});
  const calls = new Map<string, { task: string; abort: AbortController }>();
  const seen = new Set<string>();
  const replies = new Map<string, { id: string; text: string }>();
  let socket: WebSocket | undefined, capture: Awaited<ReturnType<typeof capturePcm>> | undefined, stream: MediaStream | undefined;
  let muted = false, configured = false, mounted = false, ending = false, restored = false;
  let resumeToken: string | undefined, shutdown: ReturnType<typeof setTimeout> | undefined;
  let pending: Clip | undefined, generation = -1, epoch = 0;
  let active: { source: AudioBufferSourceNode; started: number; clip: Clip; durationMs: number } | undefined;
  let queue = Promise.resolve();
  function send(value: Frame | ArrayBuffer) {
    if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 512000) throw failure();
    socket.send(value instanceof ArrayBuffer ? value : JSON.stringify(value));
  }
  function receipt(clip: Clip, extra: Frame) {
    if (socket?.readyState === WebSocket.OPEN) send({ type: 'played', id: clip.id, generation: clip.generation, ...extra });
  }
  function interrupt() {
    epoch++;
    if (active) {
      const { source, started, durationMs, clip } = active;
      active = undefined;
      source.stop();
      receipt(clip, { interrupted: true, durationMs, playedMs: Math.max(0, Math.min(durationMs, Math.round((context.currentTime - started) * 1000))) });
    }
  }
  function enqueue(clip: Clip, bytes: ArrayBuffer) {
    const current = epoch;
    queue = queue.then(async () => {
      if (current !== epoch || clip.generation < generation) return receipt(clip, { interrupted: true, playedMs: 0 });
      if (bytes.byteLength !== clip.bytes || new DataView(bytes).getUint32(0) !== 0x52494646) throw failure();
      const buffer = await context.decodeAudioData(bytes);
      const durationMs = Math.round(buffer.duration * 1000);
      if (current !== epoch) return receipt(clip, { interrupted: true, playedMs: 0, durationMs });
      if (context.state !== 'running') throw failure();
      const source = context.createBufferSource();
      source.buffer = buffer; source.connect(context.destination);
      const done = new Promise<void>(resolve => { source.onended = () => resolve(); });
      source.start();
      active = { source, started: context.currentTime, durationMs, clip };
      send({ type: 'playback_started', id: clip.id, generation: clip.generation, durationMs });
      await done;
      source.disconnect();
      if (active?.source === source) { active = undefined; receipt(clip, { durationMs }); }
    }).catch(() => receipt(clip, { failed: true }));
  }
  function clearCalls() { for (const call of calls.values()) call.abort.abort(); calls.clear(); }
  function close(error?: Error) {
    if (lifetime.signal.aborted) return;
    lifetime.abort(); clearTimeout(shutdown); signal.removeEventListener('abort', stop);
    configured = false; clearCalls(); capture?.close(); if (stream) stopTracks(stream);
    socket?.close(); interrupt(); void context.close().catch(() => {}); preview('');
    if (error) events.failure(error); else events.closed();
  }
  function stop() {
    if (ending || lifetime.signal.aborted) return;
    ending = true; clearCalls(); interrupt(); capture?.close(); if (stream) stopTracks(stream);
    if (!configured) return close();
    try { send({ type: 'end_session' }); shutdown = setTimeout(() => close(), 5000); } catch { close(); }
  }
  async function tool(frame: Frame) {
    const { callId, taskId, name, expiresAt, manifestVersion, toolVersion, protocolVersion } = frame;
    if (typeof callId !== 'string' || typeof taskId !== 'string' || seen.has(callId)) return;
    seen.add(callId);
    const envelope = { type: 'client_tool_result', callId, taskId, manifestVersion, toolVersion, protocolVersion };
    const abort = new AbortController();
    calls.set(callId, { task: taskId, abort });
    try {
      if (!mounted || ending || protocolVersion !== 1 || manifestVersion !== 1 || toolVersion !== '1' || typeof name !== 'string' ||
          !tools.some(t => t.name === name) || typeof expiresAt !== 'number' || expiresAt <= Date.now() || typeof frame.requiresConfirmation !== 'boolean') throw failure();
      const confirmed = frame.requiresConfirmation && window.confirm(`${name}\n${JSON.stringify(frame.arguments, null, 2)}`);
      if (frame.requiresConfirmation && !confirmed || Date.now() >= expiresAt) throw failure();
      const deadline = AbortSignal.timeout(Math.max(1, Math.min(2147483647, expiresAt - Date.now(), typeof frame.timeoutMs === 'number' ? frame.timeoutMs : Infinity)));
      const running = AbortSignal.any([abort.signal, deadline]);
      const result = await execute(callId, name, frame.arguments, running);
      if (!running.aborted && Date.now() < expiresAt) send({ ...envelope, isError: (result as Frame)?.isError === true, result, ...(confirmed && { confirmed }) });
    } catch { if (!abort.signal.aborted) send({ ...envelope, isError: true, result: { reason: 'Tool unavailable, denied or failed.' } }); }
    finally { calls.delete(callId); }
  }
  async function connect(recover = false) {
    const setup = AbortSignal.any([lifetime.signal, AbortSignal.timeout(25000)]);
    const ticket = await gateway.providerVoiceCredential(model, {}, setup);
    if (ticket.provider !== 'fourhz' || ending || setup.aborted) throw failure();
    const ws = socket = new WebSocket(ticket.url);
    ws.binaryType = 'arraybuffer';
    const old = recover ? resumeToken : undefined;
    await new Promise<void>((resolve, reject) => {
      let hello: Frame | undefined;
      const failed = () => { reject(failure()); close(ending ? undefined : failure()); };
      setup.addEventListener('abort', failed, { once: true });
      ws.onopen = () => send({ type: 'session.authenticate', access_token: ticket.token });
      ws.onclose = () => {
        if (lifetime.signal.aborted) return;
        if (configured && !ending && !recover && resumeToken) {
          configured = mounted = false; interrupt(); clearCalls(); pending = undefined;
          void connect(true).catch(failed);
        } else failed();
      };
      ws.onmessage = ({ data }) => {
        try {
          if (data instanceof ArrayBuffer) {
            if (!pending) throw failure();
            enqueue(pending, data); pending = undefined; return;
          }
          const e = JSON.parse(data) as Frame;
          if (e.type === 'session_ended') { close(); return; }
          if (e.type === 'authentication_failed' || e.type === 'resume_unavailable' || e.fatal || e.type === 'error' && !configured) throw failure();
          if (e.type === 'hello' && !hello) {
            hello = e;
            if (old) { send({ type: 'resume_session', token: old }); return; }
            resumeToken = typeof e.resumeToken === 'string' ? e.resumeToken : undefined;
            send(amphionConfig(ticket.engine, settings, hello)); return;
          }
          if (e.type === 'session_restored' && hello && old) {
            restored = true; resumeToken = typeof e.resumeToken === 'string' ? e.resumeToken : undefined;
            send(amphionConfig(ticket.engine, settings, hello)); return;
          }
          if (e.type === 'configured' && hello && (!old || restored)) {
            if (e.engine && e.engine !== ticket.engine) throw failure();
            configured = true;
            if (tools.length) send({ type: 'mount_capabilities', manifest: { protocolVersion: 1, manifestVersion: 1, skills: [],
              tools: tools.map(t => ({ name: t.name, description: t.description, version: '1', readOnly: false, inputSchema: t.parameters })) } });
            setup.removeEventListener('abort', failed); resolve(); return;
          }
          if (!configured || ending) return;
          if (e.type === 'capabilities_mounted') mounted = true;
          if (e.type === 'client_tool_call') void tool(e).catch(failed);
          if (e.type === 'client_tool_cancel' && typeof e.callId === 'string') {
            const call = calls.get(e.callId);
            if (call && call.task === e.taskId && e.manifestVersion === 1) call.abort.abort();
          }
          if (e.type === 'interrupt') { interrupt(); generation = Math.max(generation + 1, Number(e.generation) || 0); }
          if (e.type === 'audio') {
            if (pending || typeof e.id !== 'string' || typeof e.generation !== 'number' || typeof e.bytes !== 'number') throw failure();
            pending = { id: e.id, generation: e.generation, bytes: e.bytes }; generation = Math.max(generation, e.generation);
          }
          if (e.type === 'transcript' && typeof e.text === 'string') {
            preview(e.final ? '' : e.text);
            if (e.final && e.text.trim()) events.publish({ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: e.text }] });
          }
          if (e.type === 'assistant_delta' || e.type === 'assistant_done') {
            const key = String(e.turnId), row = replies.get(key) ?? { id: crypto.randomUUID(), text: '' };
            if (e.type === 'assistant_delta' && typeof e.text === 'string') row.text += e.text;
            if (e.type === 'assistant_done') replies.delete(key); else replies.set(key, row);
            if (row.text) events.publish({ id: row.id, role: 'assistant', parts: [{ type: 'text', text: row.text }], metadata: { providerMetadata: { fourhz: e } } });
          }
          if (e.type === 'error' || e.type === 'turn_failed') preview(String(e.code ?? '4Hz voice turn failed.'));
        } catch { failed(); }
      };
    });
  }
  try {
    signal.throwIfAborted(); signal.addEventListener('abort', stop, { once: true });
    const setup = AbortSignal.any([lifetime.signal, AbortSignal.timeout(30000)]);
    await resumed;
    stream = await getMicrophone(setup, { channelCount: 1, echoCancellation: true, noiseSuppression: true });
    await connect();
    capture = await capturePcm(stream, 16000, lifetime.signal, setup, bytes => {
      if (!ending && !muted && configured && bytes.byteLength === 1280) try { send(bytes); } catch { close(failure()); }
    }, 640, true);
    return { stop, setMuted: value => { muted = value; }, interrupt: () => { interrupt(); send({ type: 'interrupt' }); },
      sendText: text => { if (configured && !ending && [...text].length <= 4000) send({ type: 'text', text }); },
      manualTurn() {}, comment() {}, toolResult() {}, continueTools() {} };
  } catch (error) { close(); throw error; }
}
