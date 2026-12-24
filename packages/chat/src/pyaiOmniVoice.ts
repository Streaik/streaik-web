import type { ChatMessage, Gateway } from '@streaik/gateway';
import { capturePcm } from './liveTranscription';
import { stopTracks } from './microphone';
import { voicePlayback } from './socketVoiceAudio';
import type { VoiceCallbacks, VoiceSession } from './voiceConversation';

const inputRate = 24000;
const audioTag = 1, textTag = 2, controlTag = 3;
const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', { fatal: true });
const tagged = (tag: number, payload: Uint8Array) => {
  const frame = new Uint8Array(1 + payload.length);
  frame[0] = tag;
  frame.set(payload, 1);
  return frame;
};
const control = (message: object) => tagged(controlTag, encoder.encode(JSON.stringify(message)));
const turnNumber = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
const wireAudioRate = (value: unknown) => typeof value === 'string' ? Number(/^pcm16@(8000|16000|24000)$/.exec(value)?.[1]) : NaN;

export function createPyAIOmniProtocol(model: string, persona: string | undefined, io: {
  send: (frame: Uint8Array<ArrayBuffer>) => void;
  ready: () => void;
  play: (pcm: Uint8Array, rate: number) => void;
  flush: () => void;
  end: () => void;
  publish: (message: ChatMessage) => void;
  preview: (text: string) => void;
}) {
  let configuring = false, configured = false, ended = false, muted = false, outputRate = NaN, preview = '';
  const turnRows = new Map<number, string>();
  const finalized = new Set<number>();
  const voice = model.split('/')[2];
  const clearPreview = () => { preview = ''; io.preview(''); };
  return {
    receive(buffer: ArrayBuffer) {
      if (buffer.byteLength < 2 || buffer.byteLength > 512_000) throw new Error('Invalid PyAI Omni frame.');
      const frame = new Uint8Array(buffer), payload = frame.subarray(1);
      if (frame[0] === audioTag) {
        if (payload.length % 2 !== 0) throw new Error('Invalid PyAI Omni audio.');
        if (!ended && configured) io.play(payload, outputRate);
        return;
      }
      if (frame[0] === textTag) {
        if (ended || !configured) return;
        preview = (preview + decoder.decode(payload)).slice(-4000);
        io.preview(preview);
        return;
      }
      if (frame[0] !== controlTag) throw new Error('Invalid PyAI Omni frame type.');
      const event: Record<string, unknown> = JSON.parse(decoder.decode(payload));
      switch (event.event) {
        case 'hello':
          if (event.audio_in !== undefined && wireAudioRate(event.audio_in) !== inputRate)
            throw new Error('Unsupported PyAI Omni input format.');
          if (event.audio_out !== undefined) outputRate = wireAudioRate(event.audio_out);
        // Either lifecycle event may arrive first. Configure exactly once per connection.
        case 'session_started':
          if (configuring || ended) return;
          configuring = true;
          io.send(control({ type: 'configure', ...(voice ? { voice_id: voice } : {}), ...(persona ? { persona } : {}) }));
          break;
        case 'configured':
          if (!configuring || ended) return;
          if (event.audio_out !== undefined) outputRate = wireAudioRate(event.audio_out);
          if (!Number.isFinite(outputRate)) throw new Error('Unsupported PyAI Omni output format.');
          configured = true;
          io.ready();
          break;
        case 'flush': io.flush(); break;
        case 'caller_transcript': {
          const { turn, replaces_turn: replaces, text } = event;
          if (!configured || event.role !== 'user' || event.final !== true || !turnNumber(turn) || finalized.has(turn) ||
              typeof text !== 'string' || !text.trim() || text.length > 4000) return;
          const replacement = turnNumber(replaces) && replaces < turn ? replaces : undefined;
          const id = (replacement === undefined ? undefined : turnRows.get(replacement)) ?? crypto.randomUUID();
          if (replacement !== undefined) { finalized.add(replacement); turnRows.set(replacement, id); }
          finalized.add(turn);
          turnRows.set(turn, id);
          clearPreview();
          io.publish({ id, role: 'user', parts: [{ type: 'text', text }] });
          break;
        }
        case 'session_end': ended = true; io.end(); break;
        case 'error': throw new Error('PyAI Omni rejected the voice session.');
      }
    },
    audio(pcm: ArrayBuffer) {
      if (!ended) io.send(tagged(audioTag, configured && !muted ? new Uint8Array(pcm) : new Uint8Array(pcm.byteLength)));
    },
    mute(value: boolean) { muted = value; },
    stop() {
      if (ended) return;
      ended = true;
      io.send(control({ type: 'session_ending' }));
    },
  };
}

export async function startPyAIOmniVoice(gateway: Gateway, model: string, persona: string | undefined, signal: AbortSignal,
  events: VoiceCallbacks, preview: (text: string) => void): Promise<VoiceSession> {
  signal.throwIfAborted();
  const lifetime = new AbortController();
  const audio = new AudioContext();
  const resumed = audio.resume();
  void resumed.catch(() => {});
  const playback = voicePlayback(audio, { type: 'audio/pcm', rate: inputRate });
  let socket: WebSocket | undefined, stream: MediaStream | undefined, capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let stopped = false, stopping = false, closeTimer: ReturnType<typeof setTimeout> | undefined;
  let ready!: () => void;
  const configured = new Promise<void>(resolve => { ready = resolve; });
  const cancelled = new Promise<never>((_, reject) => lifetime.signal.addEventListener('abort', () => reject(lifetime.signal.reason), { once: true }));
  void cancelled.catch(() => {});
  const startup = setTimeout(() => finish(new Error('PyAI Omni did not configure in time.')), 30_000);

  const protocol = createPyAIOmniProtocol(model, persona, {
    send(frame) {
      if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 1024 * 1024 || frame.length > 256_000)
        throw new Error('PyAI Omni cannot accept more data.');
      socket.send(frame);
    },
    ready, play: (bytes, rate) => playback.playPcm(bytes, rate), flush: () => playback.interrupt(),
    end: () => finish(), publish: events.publish, preview,
  });

  function finish(error?: Error) {
    if (stopped) return;
    stopped = true;
    clearTimeout(startup); clearTimeout(closeTimer);
    signal.removeEventListener('abort', abort);
    window.removeEventListener('pagehide', abort);
    lifetime.abort(error ?? new DOMException('Aborted', 'AbortError'));
    capture?.close();
    if (stream) stopTracks(stream);
    if (socket) {
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      socket.close(1000);
    }
    playback.interrupt();
    if (audio.state !== 'closed') void audio.close().catch(() => {});
    if (error) events.failure(error); else events.closed();
  }

  function abort() {
    if (socket?.readyState === WebSocket.OPEN && socket.protocol === 'pyai.v1') {
      try { protocol.stop(); } catch { /* No retry on a closing connection. */ }
    }
    finish();
  }
  const disconnected = () => new Error('PyAI Omni disconnected. Check the browser origin and voice settings.');
  signal.addEventListener('abort', abort, { once: true });
  window.addEventListener('pagehide', abort, { once: true });
  try {
    await Promise.race([cancelled, (async () => {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } });
      if (lifetime.signal.aborted) { stopTracks(mic); lifetime.signal.throwIfAborted(); }
      stream = mic;
      const track = mic.getAudioTracks()[0];
      if (!track) throw new DOMException('No microphone was found.', 'NotFoundError');
      track.addEventListener('ended', () => finish(new Error('The microphone disconnected.')), { once: true });
      // Mint only after the permission prompt resolves. Never put the project key on a socket.
      const credential = await gateway.providerVoiceCredential(model, {}, lifetime.signal);
      lifetime.signal.throwIfAborted();
      if (credential.provider !== 'pyai') throw new Error('The gateway returned the wrong voice credential.');
      try { socket = new WebSocket(credential.url, credential.protocols); } catch { throw disconnected(); }
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => { if (socket?.protocol !== 'pyai.v1') finish(disconnected()); };
      socket.onclose = socket.onerror = () => finish(stopping ? undefined : disconnected());
      socket.onmessage = ({ data }) => {
        if (stopped) return;
        if (!(data instanceof ArrayBuffer)) { finish(disconnected()); return; }
        try { protocol.receive(data); } catch { finish(new Error('PyAI Omni returned an invalid voice event or rejected configuration.')); }
      };
      capture = await capturePcm(mic, inputRate, lifetime.signal, lifetime.signal, pcm => {
        if (stopped || stopping || socket?.readyState !== WebSocket.OPEN || socket.protocol !== 'pyai.v1') return;
        try { protocol.audio(pcm); } catch { finish(disconnected()); }
      }, inputRate / 50);
      await Promise.all([resumed, configured]);
    })()]);
    lifetime.signal.throwIfAborted();
    clearTimeout(startup);
  } catch (error) {
    if (!stopped) finish(error instanceof Error ? error : disconnected());
    throw error;
  }
  return {
    manualTurn: () => {}, toolResult: () => {}, continueTools: () => {}, comment: () => {},
    setMuted: protocol.mute,
    stop() {
      if (stopped || stopping) return;
      stopping = true;
      playback.interrupt();
      try { protocol.stop(); } catch { finish(); return; }
      closeTimer = setTimeout(() => finish(), 1200);
    },
  };
}
