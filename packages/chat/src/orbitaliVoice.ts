import { GatewayError, type Gateway } from '@streaik/gateway';
import { capturePcm } from './liveTranscription';
import { getMicrophone, stopTracks } from './microphone';
import { encodeVoiceAudio, voicePlayback } from './socketVoiceAudio';
import type { VoiceCallbacks, VoiceSession } from './voiceConversation';
import type { RealtimeSettings } from './realtimeSettings';

export async function startOrbitaliVoice(gateway: Gateway, model: string, signal: AbortSignal, events: VoiceCallbacks,
  options: RealtimeSettings['orbitali'] = {}): Promise<VoiceSession> {
  signal.throwIfAborted();
  const audio = new AudioContext();
  const playback = voicePlayback(audio, { type: 'audio/pcm', rate: 24000 });
  const lifetime = new AbortController();
  const setup = AbortSignal.any([lifetime.signal, AbortSignal.timeout(25000)]);
  let socket: WebSocket | undefined, stream: MediaStream | undefined;
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let muted = false, started = false;
  const problem = () => new GatewayError('Orbitali voice connection failed.');
  const fail = () => finish(problem());
  const stop = () => finish();
  function finish(error?: Error) {
    if (lifetime.signal.aborted) return;
    signal.removeEventListener('abort', stop);
    setup.removeEventListener('abort', fail);
    lifetime.abort(error);
    capture?.close();
    if (stream) stopTracks(stream);
    playback.interrupt();
    void audio.close().catch(() => {});
    if (socket) {
      socket.onmessage = socket.onerror = socket.onclose = null;
      if (socket.readyState === WebSocket.OPEN) try { socket.send(JSON.stringify({ type: 'stop' })); } catch { /* disconnected */ }
      socket.close();
    }
    if (error) events.failure(error); else events.closed();
  }
  signal.addEventListener('abort', stop, { once: true });
  setup.addEventListener('abort', fail, { once: true });
  try {
    await audio.resume();
    stream = await getMicrophone(setup, { channelCount: 1, echoCancellation: true, noiseSuppression: true });
    const ticket = await gateway.providerVoiceCredential(model, options, setup);
    setup.throwIfAborted();
    if (ticket.provider !== 'orbitali' || ticket.joinBy * 1000 <= Date.now()) throw problem();
    const ws = socket = new WebSocket(ticket.url);
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(setup.reason);
      setup.addEventListener('abort', abort, { once: true });
      ws.onerror = fail;
      ws.onclose = event => started && event.code === 1000 ? stop() : fail();
      ws.onmessage = ({ data }) => {
        try {
          if (typeof data !== 'string' || data.length > 2 * 1024 * 1024) throw problem();
          const packet = JSON.parse(data);
          if (packet.type === 'session.started' && !started) {
            started = true;
            setup.removeEventListener('abort', abort);
            resolve();
          }
          if (!started) return;
          if (packet.type === 'clear') playback.interrupt();
          if (packet.type === 'output_audio') {
            if (packet.encoding !== 'pcm16' || packet.sampleRate !== 24000 || typeof packet.audio !== 'string') throw problem();
            playback.play(packet.audio);
          }
          if (packet.type === 'transcript' && (packet.role === 'assistant' || packet.role === 'user') && typeof packet.text === 'string' && packet.text)
            events.publish({ id: crypto.randomUUID(), role: packet.role, parts: [{ type: 'text', text: packet.text }] });
        } catch { fail(); }
      };
    });
    capture = await capturePcm(stream, 16000, lifetime.signal, setup, bytes => {
      if (muted || lifetime.signal.aborted) return;
      try {
        if (ws.bufferedAmount > 128000 || ws.readyState !== WebSocket.OPEN) throw problem();
        ws.send(JSON.stringify({ type: 'input_audio', audio: encodeVoiceAudio(bytes, { type: 'audio/pcm', rate: 16000 }) }));
      } catch { fail(); }
    }, 320);
    setup.throwIfAborted();
    setup.removeEventListener('abort', fail);
  } catch {
    fail(); signal.throwIfAborted(); throw problem();
  }
  return { stop, setMuted: value => { muted = value; }, manualTurn() {}, toolResult() {}, continueTools() {}, comment() {} };
}
