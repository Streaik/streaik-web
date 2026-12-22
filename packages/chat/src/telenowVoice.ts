import { GatewayError, type Gateway } from '@streaik/gateway';
import { capturePcm } from './liveTranscription';
import { getMicrophone, stopTracks } from './microphone';
import { encodeVoiceAudio, voicePlayback } from './socketVoiceAudio';
import type { VoiceCallbacks, VoiceSession } from './voiceConversation';

const rate = 8000;
const mulaw = { type: 'audio/pcmu' } as const;

export async function startTelenowVoice(gateway: Gateway, model: string, signal: AbortSignal, events: VoiceCallbacks,
  preview: (text: string) => void): Promise<VoiceSession> {
  signal.throwIfAborted();
  const context = new AudioContext();
  const resumed = context.resume(); void resumed.catch(() => {});
  const playback = voicePlayback(context, mulaw);
  const lifetime = new AbortController();
  const running = lifetime.signal;
  const setup = AbortSignal.any([running, AbortSignal.timeout(25_000)]);
  let stream: MediaStream | undefined, socket: WebSocket | undefined;
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let joinTimer: ReturnType<typeof setTimeout> | undefined;
  let connected = false, started = false, muted = false;
  const problem = () => new GatewayError('The Telenow voice session could not connect or was interrupted. Start a new call to try again.');
  const stop = () => finish();
  const startupFailed = () => finish(problem());

  function finish(error?: Error) {
    if (running.aborted) return;
    setup.removeEventListener('abort', startupFailed);
    lifetime.abort(error);
    clearTimeout(joinTimer);
    signal.removeEventListener('abort', stop);
    capture?.close();
    if (stream) stopTracks(stream);
    if (socket) { socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null; socket.close(); }
    playback.interrupt();
    if (context.state !== 'closed') void context.close().catch(() => {});
    preview('');
    if (error) events.failure(error); else events.closed();
  }

  function send(packet: object) {
    if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 128_000) throw problem();
    socket.send(JSON.stringify(packet));
  }

  signal.addEventListener('abort', stop, { once: true });
  setup.addEventListener('abort', startupFailed, { once: true });
  try {
    stream = await getMicrophone(setup, { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    await resumed;
    const ticket = await gateway.providerVoiceCredential(model, {}, setup);
    setup.throwIfAborted();
    if (ticket.provider !== 'telenow') throw problem();
    const { joinBy, url } = ticket;
    let sessionId: string | undefined = ticket.sessionId;
    socket = new WebSocket(url);
    const live = new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(setup.reason);
      setup.addEventListener('abort', onAbort, { once: true });
      const start = () => {
        if (started || running.aborted) return;
        if (!sessionId || Date.now() >= joinBy * 1000) throw problem();
        started = true;
        send({ event: 'start', sessionId });
        sessionId = undefined;
      };
      joinTimer = setTimeout(startupFailed, Math.max(0, Math.min(20_000, joinBy * 1000 - Date.now())));
      socket!.onopen = () => { try { start(); } catch { finish(problem()); } };
      socket!.onerror = socket!.onclose = () => finish(problem());
      socket!.onmessage = ({ data }) => {
        try {
          if (typeof data !== 'string' || data.length > 2 * 1024 * 1024) throw problem();
          const event = JSON.parse(data);
          if (event.event === 'ready') start();
          if (event.event === 'ping' && typeof event.t === 'number') send({ event: 'pong', t: event.t });
          if (event.event === 'error') throw problem();
          if (event.event === 'session_end') { finish(connected ? undefined : problem()); return; }
          if (!started) return;
          if (event.event === 'connected' && !connected) {
            if (Date.now() >= joinBy * 1000) throw problem();
            clearTimeout(joinTimer);
            connected = true;
            setup.removeEventListener('abort', onAbort);
            resolve();
          }
          if (!connected) return;
          if (event.event === 'media') {
            if (event.format !== 'mulaw' || event.sampleRate !== rate || typeof event.data !== 'string') throw problem();
            playback.play(event.data);
          } else if (event.event === 'clear') playback.interrupt();
          else if (event.event === 'transcript' && (event.role === 'user' || event.role === 'assistant') &&
              typeof event.text === 'string' && typeof event.isFinal === 'boolean') {
            const text = event.text.trim().slice(0, 32_000);
            preview(event.isFinal ? '' : text);
            if (text && event.isFinal) events.publish({ id: crypto.randomUUID(), role: event.role, parts: [{ type: 'text', text }] });
          }
        } catch { finish(problem()); }
      };
    });
    await live;
    capture = await capturePcm(stream, rate, running, setup, bytes => {
      if (muted || running.aborted || bytes.byteLength !== 320) return;
      try { send({ event: 'media', data: encodeVoiceAudio(bytes, mulaw) }); } catch { finish(problem()); }
    }, 160);
    running.throwIfAborted();
    setup.removeEventListener('abort', startupFailed);
  } catch (error) {
    if (!running.aborted) finish(setup.aborted ? problem() : error instanceof Error ? error : problem());
    throw error;
  }
  return { stop, setMuted: value => { muted = value; }, manualTurn() {}, toolResult() {}, continueTools() {}, comment() {} };
}
