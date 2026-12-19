import { GatewayError } from '@streaik/gateway';
import type { Gateway } from '@streaik/gateway';
import { capturePcm } from './liveTranscription';
import { getMicrophone, stopTracks } from './microphone';
import { providerVoiceRows } from './providerVoiceRows';
import { encodeVoiceAudio, voicePlayback } from './socketVoiceAudio';
import type { VoiceCallbacks, VoiceCall, VoiceSession } from './voiceConversation';

const pcm = { type: 'audio/pcm', rate: 16000 } as const;
const encoder = new TextEncoder();
const validRole = (role: unknown): role is 'user' | 'assistant' => role === 'user' || role === 'assistant';

export async function startAgentVoiceSocket(gateway: Gateway, model: string, provider: 'cartesia' | 'smallestai',
  signal: AbortSignal, events: VoiceCallbacks, tools: ReadonlySet<string>): Promise<VoiceSession> {
  signal.throwIfAborted();
  const cartesia = provider === 'cartesia';
  const problem = () => new GatewayError(`${cartesia ? 'Cartesia' : 'Smallest AI'} could not start or keep the voice session.`);
  const context = new AudioContext();
  const resumed = context.resume(); void resumed.catch(() => {});
  const playback = voicePlayback(context, pcm);
  const publish = providerVoiceRows(events);
  const lifetime = new AbortController();
  const running = lifetime.signal;
  const startup = AbortSignal.any([running, AbortSignal.timeout(25_000)]);
  const pending = new Map<string, boolean>();
  const queued: { call: VoiceCall; reply: boolean }[] = [];
  const seen = new Set<string>();
  const sequence = { user: 0, assistant: 0 };
  let stream: MediaStream | undefined, socket: WebSocket | undefined;
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let serving = false, toolMessage: string | undefined;
  let ready = false, muted = false, stopping = false, outputRate = 16000, carry = '';
  const abort = () => finish();

  function finish(error?: Error) {
    if (running.aborted) return;
    lifetime.abort(error);
    signal.removeEventListener('abort', abort);
    clearTimeout(timer);
    capture?.close();
    if (stream) stopTracks(stream);
    if (socket) { socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null; socket.close(1000); }
    playback.interrupt();
    if (context.state !== 'closed') void context.close().catch(() => {});
    if (toolMessage) events.cancelTools?.(toolMessage);
    pending.clear();
    queued.length = 0;
    if (error) events.failure(error); else events.closed();
  }

  function send(packet: object) {
    if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 256_000) throw problem();
    socket.send(JSON.stringify(packet));
  }

  function play(audio: unknown) {
    if (typeof audio !== 'string' || audio.length > 1024 * 1024) throw problem();
    const raw = carry + atob(audio);
    const length = raw.length - (raw.length % 2);
    carry = raw.slice(length);
    if (length) playback.play(btoa(raw.slice(0, length)), `audio/pcm;rate=${outputRate}`);
  }

  function publishTools() {
    if (!serving || toolMessage || stopping || running.aborted || !queued.length) return;
    const row = toolMessage = crypto.randomUUID();
    const batch = queued.splice(0);
    for (const { call, reply } of batch) pending.set(call.id, reply);
    events.tools({ id: row, role: 'assistant', parts: [] }, batch.map(item => item.call));
  }

  function cartesiaEvent(event: Record<string, unknown>) {
    switch (event.type) {
      case 'audio_output': if (!stopping) play(event.audio); return;
      case 'audio_output_clear': playback.interrupt(); carry = ''; return;
      case 'turn_output_text_delta':
        if (Number.isSafeInteger(event.turn)) publish('assistant', String(event.turn), event.text, false, true);
        return;
      case 'turn_ended': {
        const role = event.role === 'agent' ? 'assistant' : event.role;
        if (Number.isSafeInteger(event.turn) && validRole(role))
          publish(role, String(event.turn), event.text, true, false, { realtime: true, model, providerMetadata: { cartesia: {
            turn: event.turn, interrupted: event.interrupted, start_time: event.start_time, end_time: event.end_time,
          } } });
        return;
      }
      case 'client_tool_call': {
        if (stopping) return;
        const { tool_call_id: id, tool_name: name, parameters } = event;
        if (typeof id !== 'string' || !id || id.length > 256 || seen.has(id)) return;
        if (seen.size >= 4096 || pending.size + queued.length >= 64) throw problem();
        seen.add(id);
        const reply = event.expects_response === true;
        if (typeof name !== 'string' || !tools.has(name)) {
          if (reply) send({ type: 'client_tool_result', tool_call_id: id, result: 'Tool not enabled.', is_error: true });
          return;
        }
        queued.push({ call: { id, name, input: typeof parameters === 'string' ? JSON.parse(parameters) : parameters }, reply });
        publishTools();
      }
    }
  }

  function atomsEvent(event: Record<string, unknown>) {
    if (event.type === 'output_audio.delta' && !stopping) play(event.audio);
    else if (event.type === 'interruption') { playback.interrupt(); carry = ''; }
    else if (event.type === 'transcript' || event.type === 'transcript.delta') {
      if (!validRole(event.role) || typeof event.text !== 'string') throw problem();
      const final = event.type === 'transcript';
      publish(event.role, typeof event.item_id === 'string' ? event.item_id : String(sequence[event.role]), event.text, final);
      if (final) sequence[event.role]++;
    } else if (event.type === 'session.closed') {
      if (event.reason === 'setup_failed') throw problem();
      finish();
    }
  }

  signal.addEventListener('abort', abort, { once: true });
  try {
    stream = await getMicrophone(startup);
    startup.throwIfAborted();
    const credential = await gateway.providerVoiceCredential(model, cartesia ? { expires_in: 60 } : {}, startup);
    startup.throwIfAborted();
    if (credential.provider !== provider || !('url' in credential)) throw problem();
    const target = socket = new WebSocket(credential.url);
    await new Promise<void>((resolve, reject) => {
      const cancelled = () => { startup.removeEventListener('abort', cancelled); reject(startup.reason); };
      startup.addEventListener('abort', cancelled, { once: true });
      target.onopen = () => {
        if (!cartesia) return;
        try { send({ type: 'session_create', audio: { input_format: 'pcm_16000', output_delivery: 'speaking_pace' } }); }
        catch { finish(problem()); }
      };
      target.onerror = () => finish(stopping ? undefined : problem());
      target.onclose = () => finish(stopping ? undefined : problem());
      target.onmessage = ({ data }) => {
        if (running.aborted) return;
        try {
          if (typeof data !== 'string' || data.length > 2_000_000) throw problem();
          const event = JSON.parse(data) as Record<string, unknown>;
          if (event.type === 'error') { if (!cartesia || !ready || event.fatal === true) throw problem(); return; }
          if (!ready) {
            if (event.type === 'session.closed') throw problem();
            if (event.type !== (cartesia ? 'session_ready' : 'session.created')) return;
            if (!cartesia) {
              const rate = event.sample_rate;
              if (typeof rate !== 'number' || ![8000, 16000, 24000, 44100].includes(rate) ||
                (event.input_audio_format != null && event.input_audio_format !== 'pcm_16000') ||
                (event.output_audio_format != null && event.output_audio_format !== `pcm_${rate}`)) throw problem();
              outputRate = rate;
            }
            ready = true; startup.removeEventListener('abort', cancelled); resolve();
          } else if (cartesia) cartesiaEvent(event);
          else atomsEvent(event);
        } catch { finish(problem()); }
      };
      if (startup.aborted) cancelled();
    });
    await resumed;
    startup.throwIfAborted();
    capture = await capturePcm(stream, pcm.rate, running, startup, bytes => {
      if (muted || stopping || running.aborted) return;
      try { send({ type: cartesia ? 'audio_input' : 'input_audio_buffer.append', audio: encodeVoiceAudio(bytes, pcm) }); }
      catch { finish(problem()); }
    });
    startup.throwIfAborted();
    // Let the caller install the session before publishing early agent tool calls.
    setTimeout(() => { serving = true; if (!running.aborted) { try { publishTools(); } catch { finish(problem()); } } }, 0);
    return {
      comment() {}, continueTools() { toolMessage = undefined; publishTools(); },
      manualTurn() { if (!cartesia && !stopping && !running.aborted) { try { send({ type: 'input_audio_buffer.commit' }); } catch { finish(problem()); } } },
      setMuted(value) { muted = value; stream?.getAudioTracks().forEach(track => { track.enabled = !value; }); },
      ...(!cartesia && { sendText(text: string) {
        if (!text.trim() || text.length > 16_000 || stopping || running.aborted) throw new GatewayError('Enter between 1 and 16,000 characters for a voice turn.');
        send({ type: 'input_text.send', text });
      } }),
      toolResult(id, value) {
        const reply = pending.get(id);
        if (reply === undefined) return;
        pending.delete(id);
        if (!reply || running.aborted) return;
        try {
          const result = JSON.stringify(value) ?? 'null';
          const tooLong = encoder.encode(result).length > 4096;
          const isError = tooLong || (value as { isError?: boolean } | null)?.isError === true;
          send({ type: 'client_tool_result', tool_call_id: id, result: tooLong ? 'Tool result exceeds the 4096-byte limit.' : result, is_error: isError });
        } catch { finish(problem()); }
      },
      stop() {
        if (stopping || running.aborted) return;
        stopping = true;
        if (cartesia) { finish(); return; }
        capture?.close(); if (stream) stopTracks(stream);
        playback.interrupt();
        try { send({ type: 'session.close' }); timer = setTimeout(() => finish(), 1500); }
        catch { finish(); }
      },
    };
  } catch (error) {
    const failure = signal.aborted ? undefined : error instanceof GatewayError || error instanceof DOMException && error.name === 'NotAllowedError' ? error : problem();
    finish(failure);
    throw failure ?? signal.reason;
  }
}
