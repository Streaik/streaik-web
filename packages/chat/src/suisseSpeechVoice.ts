import { GatewayError, type Gateway } from '@streaik/gateway';
import { capturePcm } from './liveTranscription';
import { getMicrophone, stopTracks } from './microphone';
import { voicePlayback } from './socketVoiceAudio';
import type { VoiceCall, VoiceCallbacks, VoiceSession } from './voiceConversation';

type Packet = Record<string, unknown>;
type Tool = { name: string; description?: string; parameters?: unknown };
type Setup = {
  native?: Packet; instructions?: string; tools: Tool[];
  execute(call: VoiceCall, signal: AbortSignal): Promise<unknown>;
  preview(text: string): void; notice(text: string): void;
};
const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Packet : {};
const text = (value: unknown) => typeof value === 'string' ? value : '';
const seconds = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
const settings = ['language', 'dialect', 'voice', 'greeting', 'instructions', 'turn_taking', 'vocabulary', 'max_duration_s',
  'transcripts', 'languages', 'pronunciations', 'speed', 'end_conversation', 'transfer_targets'];

export async function startSuisseSpeechVoice(gateway: Gateway, model: string, setup: Setup, signal: AbortSignal, events: VoiceCallbacks): Promise<VoiceSession> {
  signal.throwIfAborted();
  const context = new AudioContext();
  const resumed = context.resume(); void resumed.catch(() => {});
  const playback = voicePlayback(context, { type: 'audio/pcm', rate: 24000 });
  const lifetime = new AbortController();
  const running = lifetime.signal;
  const starting = AbortSignal.any([signal, running, AbortSignal.timeout(25_000)]);
  const providerSettings = Object.fromEntries(settings.filter(key => setup.native?.[key] !== undefined).map(key => [key, setup.native![key]]));
  const session: Packet = { ...(setup.instructions && { instructions: setup.instructions }), ...providerSettings,
    input: { encoding: 'pcm16', sample_rate_hz: 16000 }, output: { encoding: 'pcm16', sample_rate_hz: 24000, transport: 'json' },
    tools: setup.tools.map(({ name, description, parameters }) => ({ name, description, parameters: parameters ?? { type: 'object' } })) };
  const names = new Set(setup.tools.map(tool => tool.name));
  const calls = new Set<string>();
  const replies = new Map<string, { id: string; draft: string; marked: number; played: number;
    frames: { start: number; duration: number }[]; cleared?: boolean; done?: boolean }>();
  let stream: MediaStream | undefined, socket: WebSocket | undefined;
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let drain: ReturnType<typeof setTimeout> | undefined, marks: ReturnType<typeof setInterval> | undefined;
  let ready = false, ending = false, muted = false, completed = false, manual = false;
  const problem = () => new GatewayError('SuisseSpeech did not complete the voice session. Start a new call to try again.');
  function finish(error?: Error) {
    if (running.aborted) return;
    lifetime.abort(error);
    signal.removeEventListener('abort', abort);
    clearTimeout(drain); clearInterval(marks);
    capture?.close();
    if (stream) stopTracks(stream);
    if (socket) { socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null; socket.close(); }
    playback.interrupt();
    if (context.state !== 'closed') void context.close().catch(() => {});
    setup.preview('');
    if (error) events.failure(error); else events.closed();
  }
  const abort = () => finish();
  function send(packet: Packet | ArrayBuffer) {
    if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 128_000) throw problem();
    socket.send(packet instanceof ArrayBuffer ? packet : JSON.stringify(packet));
  }
  function mark(replyId: string, reply: (typeof replies extends Map<string, infer T> ? T : never)) {
    if (reply.cleared) return;
    const now = context.currentTime;
    while (reply.frames[0] && now >= reply.frames[0].start + reply.frames[0].duration) reply.played += reply.frames.shift()!.duration;
    const frame = reply.frames[0];
    const value = Math.floor(1000 * (reply.played + (frame ? Math.max(0, now - frame.start) : 0)));
    if (value > reply.marked) { send({ type: 'playback.mark', reply_id: replyId, played_ms: value }); reply.marked = value; }
  }
  function clearReply(id?: string) {
    for (const [key, reply] of replies) if (!reply.cleared && (!id || key === id)) {
      mark(key, reply);
      reply.cleared = true;
      reply.frames = [];
    }
    playback.interrupt();
    setup.preview('');
  }
  async function tool(event: Packet) {
    const id = text(event.call_id), name = text(event.name), input = record(event.arguments);
    if (!id || calls.has(id)) return;
    calls.add(id);
    const row = crypto.randomUUID();
    const part = { type: 'dynamic-tool', toolName: name, toolCallId: id, input } as const;
    events.publish({ id: row, role: 'assistant', parts: [{ ...part, state: 'input-available' }], metadata: { providerMetadata: { suissespeech: { reply_id: event.reply_id } } } });
    let output: unknown, error: string | undefined;
    const timeout = AbortSignal.any([running, AbortSignal.timeout(27_000)]);
    let cancel: (() => void) | undefined;
    try {
      if (!names.has(name)) throw new Error('The tool is not enabled.');
      output = await Promise.race([setup.execute({ id, name, input }, timeout), new Promise<never>((_, reject) => {
        cancel = () => reject(new Error('Tool execution timed out.'));
        timeout.addEventListener('abort', cancel, { once: true });
      })]);
      if (output === undefined) output = null;
      if (new TextEncoder().encode(JSON.stringify(output)).length > 60_000) throw new Error('Tool output is too large.');
    } catch { error = 'Tool execution failed.'; output = { error }; }
    finally { if (cancel) timeout.removeEventListener('abort', cancel); }
    if (running.aborted || ending) return;
    try {
      send({ type: 'tool.result', call_id: id, output });
      events.publish({ id: row, role: 'assistant', parts: [error ? { ...part, state: 'output-error', errorText: error }
        : { ...part, state: 'output-available', output }], metadata: { providerMetadata: { suissespeech: { reply_id: event.reply_id } } } });
    } catch { finish(problem()); }
  }

  signal.addEventListener('abort', abort, { once: true });
  try {
    stream = await getMicrophone(starting, { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    await resumed;
    const locked = setup.native?.lock === true;
    const credential = await gateway.providerVoiceCredential(model, locked ? { session, lock: true } : {}, starting);
    starting.throwIfAborted();
    if (credential.provider !== 'suissespeech') throw problem();
    socket = new WebSocket(credential.url, credential.protocols);
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(starting.reason);
      starting.addEventListener('abort', fail, { once: true });
      socket!.onopen = () => { try { send({ ...(locked ? {} : session), type: 'session.start' }); } catch { finish(problem()); } };
      socket!.onerror = socket!.onclose = () => finish(problem());
      socket!.onmessage = ({ data }) => {
        try {
          if (typeof data !== 'string' || data.length > 4_000_000) throw problem();
          const event = record(JSON.parse(data));
          if (event.type === 'error') {
            if (!ready) throw problem();
            const code = text(event.code);
            if (/^agent\.[a-z_]{1,60}$/.test(code)) setup.notice(`SuisseSpeech: ${code}`);
            return;
          }
          if (event.type === 'session.ready' && !ready) {
            const input = record(event.input), output = record(event.output);
            if (input.encoding !== 'pcm16' || input.sample_rate_hz !== 16000 || output.encoding !== 'pcm16' || output.sample_rate_hz !== 24000 || output.transport !== 'json') throw problem();
            ready = true;
            manual = record(event.turn_taking).mode === 'manual';
            starting.removeEventListener('abort', fail);
            resolve();
            return;
          }
          if (!ready) return;
          const replyId = text(event.reply_id);
          const reply = replies.get(replyId);
          switch (event.type) {
            case 'user.transcript.partial': setup.preview(text(event.text)); break;
            case 'user.transcript.final':
              setup.preview('');
              if (text(event.text).trim()) events.publish({ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: text(event.text) }],
                metadata: { providerMetadata: { suissespeech: event } } });
              break;
            case 'reply.started':
              if (replyId) replies.set(replyId, { id: crypto.randomUUID(), draft: '', marked: 0, played: 0, frames: [] });
              break;
            case 'audio.chunk':
              if (!ending && reply && !reply.cleared && typeof event.data === 'string') {
                const bytes = Uint8Array.from(atob(event.data), ch => ch.charCodeAt(0));
                if (!bytes.length || bytes.length % 2 || bytes.length > 1920) throw problem();
                const frame = playback.playPcm(bytes, 24000);
                if (frame) reply.frames.push(frame);
              }
              break;
            case 'audio.clear': clearReply(replyId || undefined); break;
            case 'reply.transcript.delta':
              if (reply && !reply.cleared) { reply.draft += text(event.text); setup.preview(reply.draft); }
              break;
            case 'reply.done':
              setup.preview('');
              if (reply && !reply.done) {
                reply.done = true;
                const transcript = text(event.transcript) || (event.status === 'completed' ? reply.draft : '');
                if (transcript.trim()) events.publish({ id: reply.id, role: 'assistant', parts: [{ type: 'text', text: transcript }],
                  metadata: { providerMetadata: { suissespeech: event } } });
              }
              break;
            case 'tool.call': if (!ending) void tool(event); break;
            case 'transfer.requested': setup.notice(`Transfer requested: ${text(event.target)}`); break;
            case 'session.complete':
              if (completed) break;
              completed = true;
              events.publish({ id: crypto.randomUUID(), role: 'assistant', parts: [], metadata: {
                usage: { durationInSeconds: seconds(event.duration_s) }, providerMetadata: { suissespeech: { ...event, usageScope: 'session', usageFinal: true } },
              } });
              if (!ending && playback.remaining() > 0) {
                clearInterval(marks);
                socket!.onclose = null;
                drain = setTimeout(() => finish(), playback.remaining() * 1000);
              } else finish();
              break;
          }
        } catch { finish(problem()); }
      };
    });
    capture = await capturePcm(stream, 16000, running, starting, bytes => {
      if (ending || completed || !bytes.byteLength) return;
      try { send(muted ? new ArrayBuffer(bytes.byteLength) : bytes); } catch { finish(problem()); }
    }, 640);
    marks = setInterval(() => {
      if (ending || completed) return;
      try { for (const [id, reply] of replies) { mark(id, reply); if (reply.done && !reply.frames.length) replies.delete(id); } }
      catch { finish(problem()); }
    }, 240);
  } catch (error) {
    if (!running.aborted) finish(error instanceof DOMException && !starting.aborted ? error : problem());
    throw error;
  }
  function control(packet: Packet) {
    if (ending || completed || running.aborted) return;
    try { send(packet); } catch { finish(problem()); }
  }
  return {
    stop() {
      if (ending || running.aborted) return;
      if (completed) { finish(); return; }
      try { clearReply(); send({ type: 'session.end' }); }
      catch { finish(problem()); return; }
      ending = true;
      capture?.close();
      if (stream) stopTracks(stream);
      drain = setTimeout(() => finish(problem()), 10_000);
    },
    setMuted: value => { muted = value; },
    interrupt() { if (!ending && !completed && !running.aborted) try { clearReply(); send({ type: 'interrupt' }); } catch { finish(problem()); } },
    manualTurn() { if (manual) control({ type: 'input.commit' }); },
    sendText(value) { if (value.trim()) control({ type: 'text.input', text: value }); },
    toolResult() {}, continueTools() {}, comment() {},
  };
}
