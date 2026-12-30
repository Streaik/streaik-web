import { GatewayError, type Gateway } from '@streaik/gateway';
import { capturePcm } from './liveTranscription';
import { getMicrophone, stopTracks } from './microphone';
import { voicePlayback } from './socketVoiceAudio';
import type { RealtimeSettings } from './realtimeSettings';
import type { VoiceCallbacks, VoiceSession } from './voiceConversation';

const failure = () => new GatewayError('The 60dB voice call could not connect or was interrupted.');

export async function startDb60Voice(gateway: Gateway, model: string, signal: AbortSignal, events: VoiceCallbacks,
  settings: RealtimeSettings['db60'] = {}): Promise<VoiceSession> {
  signal.throwIfAborted();
  const lifetime = new AbortController();
  const setup = AbortSignal.any([lifetime.signal, AbortSignal.timeout(25_000)]);
  let mic: MediaStream | undefined, peer: RTCPeerConnection | undefined, audio: HTMLAudioElement | undefined;
  let socket: WebSocket | undefined, context: AudioContext | undefined, playback: ReturnType<typeof voicePlayback> | undefined;
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined, clock: ReturnType<typeof setInterval> | undefined;
  let muted = false, started = false, ready = false;
  const queue: Uint8Array<ArrayBuffer>[] = [];
  const stop = () => finish(false, true);
  const failed = () => finish(true);
  function finish(error = false, local = false) {
    if (lifetime.signal.aborted) return;
    setup.removeEventListener('abort', failed);
    signal.removeEventListener('abort', stop);
    lifetime.abort();
    clearInterval(clock);
    queue.length = 0;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      if (local && socket.readyState === WebSocket.OPEN) {
        try { socket.send(JSON.stringify({ event: 'stop' })); } catch { /* already closed */ }
      }
      socket.close();
    }
    capture?.close();
    playback?.interrupt();
    if (context && context.state !== 'closed') void context.close().catch(() => {});
    if (mic) stopTracks(mic);
    if (peer) { peer.ontrack = peer.onconnectionstatechange = peer.onicegatheringstatechange = null; peer.close(); }
    if (audio) { audio.pause(); audio.srcObject = null; }
    if (error) events.failure(failure()); else events.closed();
  }
  signal.addEventListener('abort', stop, { once: true });
  setup.addEventListener('abort', failed, { once: true });
  try {
    mic = await getMicrophone(setup, { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    setup.throwIfAborted();
    if (settings.transport === 'webrtc') {
      // Only the completed SDP offer goes through the broker. Never retry as another billed call.
      const pc = peer = new RTCPeerConnection();
      const output = audio = new Audio();
      for (const track of mic.getAudioTracks()) pc.addTrack(track, mic);
      const control = pc.createDataChannel('control');
      control.onclose = () => finish(!ready);
      pc.ontrack = event => {
        output.srcObject = event.streams[0] ?? new MediaStream([event.track]);
        void output.play().catch(failed);
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') failed();
        else if (pc.connectionState === 'closed') finish();
      };
      await pc.setLocalDescription(await pc.createOffer());
      setup.throwIfAborted();
      if (pc.iceGatheringState !== 'complete') await new Promise<void>((resolve, reject) => {
        const cancel = () => reject(failure());
        setup.addEventListener('abort', cancel, { once: true });
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState !== 'complete') return;
          setup.removeEventListener('abort', cancel);
          pc.onicegatheringstatechange = null;
          resolve();
        };
      });
      setup.throwIfAborted();
      const offer = pc.localDescription?.sdp;
      if (!offer) throw failure();
      const sdp = await gateway.agentVoiceSession(model, offer, setup);
      await pc.setRemoteDescription({ type: 'answer', sdp });
    } else {
      context = new AudioContext();
      await context.resume();
      playback = voicePlayback(context, { type: 'audio/pcm', rate: 8000 });
      capture = await capturePcm(mic, 8000, lifetime.signal, setup, bytes => {
        if (!started || muted || bytes.byteLength !== 320) return;
        if (queue.length >= 5) queue.shift();
        queue.push(new Uint8Array(bytes));
      }, 160, true);
      setup.throwIfAborted();
      const ticket = await gateway.providerVoiceCredential(model, { overrides: settings.overrides, metadata: settings.metadata }, setup);
      setup.throwIfAborted();
      if (ticket.provider !== 'db60' || Date.now() >= ticket.joinBy * 1000) throw failure();
      const ws = socket = new WebSocket(ticket.url);
      ws.binaryType = 'arraybuffer';
      await new Promise<void>((resolve, reject) => {
        const expiry = setTimeout(failed, ticket.joinBy * 1000 - Date.now());
        const cancel = () => { clearTimeout(expiry); reject(failure()); };
        setup.addEventListener('abort', cancel, { once: true });
        ws.onerror = failed;
        ws.onclose = e => finish(!started || e.code !== 1000);
        ws.onopen = () => {
          clearTimeout(expiry);
          if (Date.now() >= ticket.joinBy * 1000) return failed();
          try { ws.send(JSON.stringify({ event: 'start', format: 'pcm16' })); } catch { failed(); }
        };
        ws.onmessage = ({ data }) => {
          try {
            if (data instanceof ArrayBuffer) {
              if (!started || data.byteLength !== 320 || playback!.remaining() > 3) throw failure();
              playback!.playPcm(new Uint8Array(data), 8000);
              return;
            }
            if (typeof data !== 'string' || data.length >= 4096) throw failure();
            switch (JSON.parse(data).event) {
              case 'started':
                if (started) return;
                started = true;
                setup.removeEventListener('abort', cancel);
                clock = setInterval(() => {
                  if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 16_000) return failed();
                  try { ws.send(queue.shift() ?? new Uint8Array(320)); } catch { failed(); }
                }, 20);
                resolve();
                break;
              case 'clear': playback!.interrupt(); break;
              case 'transfer': ws.send(JSON.stringify({ event: 'transfer_result', outcome: 'failed' })); break;
              case 'dtmf': break;
              case 'hangup': case 'ended': finish(!started); break;
              case 'error': failed(); break;
            }
          } catch { failed(); }
        };
      });
    }
    setup.throwIfAborted();
    ready = true;
    setup.removeEventListener('abort', failed);
  } catch {
    failed();
    signal.throwIfAborted();
    throw failure();
  }
  return { stop, setMuted(value) {
    muted = value;
    queue.length = 0;
    if (peer) for (const track of mic!.getAudioTracks()) track.enabled = !value;
  }, manualTurn() {}, toolResult() {}, continueTools() {}, comment() {} };
}
