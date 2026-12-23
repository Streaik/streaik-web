import type { Gateway, TokenRates } from '@streaik/gateway';
import { googleLiveVideo } from './googleLiveVideo';
import { capturePcm } from './liveTranscription';
import { stopTracks } from './microphone';
import { encodeVoiceAudio, voicePlayback, voiceSampleRate } from './socketVoiceAudio';
import { createSocketVoiceProtocol } from './socketVoiceProtocol';
import type { SocketVoiceSetup } from './socketVoiceSettings';
import type { VoiceCallbacks, VoiceSession } from './voiceConversation';

export async function startSocketVoiceConversation(gateway: Gateway, model: string, setup: SocketVoiceSetup,
  signal: AbortSignal, events: VoiceCallbacks, rates?: TokenRates): Promise<VoiceSession> {
  signal.throwIfAborted();
  const label = setup.provider === 'google' ? 'Gemini Live' : 'Grok Voice';
  const lifetime = new AbortController();
  const audio = setup.textOnly ? undefined : new AudioContext();
  const playback = audio ? voicePlayback(audio, setup.output) : undefined;
  const resumed = audio?.resume() ?? Promise.resolve();
  void resumed.catch(() => {});
  let stream: MediaStream | undefined, socket: WebSocket | undefined, capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let microphoneRequest: AbortController | undefined;
  let stopped = false, stopping = false, ready = false;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  const startup = setTimeout(() => finish(new Error(`${label} did not connect in time.`)), 30_000);
  const abort = () => finish();
  let opened!: () => void, closed!: (error: Error) => void;
  const handshake = new Promise<void>((resolve, reject) => { opened = resolve; closed = reject; });
  void handshake.catch(() => {});
  // Abort releases resources immediately even if the browser leaves its microphone prompt open.
  const cancelled = new Promise<never>((_, reject) => lifetime.signal.addEventListener('abort', () => reject(lifetime.signal.reason), { once: true }));
  void cancelled.catch(() => {});
  const adapter = createSocketVoiceProtocol(setup, { ...events, closed: () => finish() }, {
    send(event) {
      if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 1024 * 1024) throw new Error(`${label} connection cannot accept more data.`);
      const payload = JSON.stringify(event);
      if (payload.length > 256_000) throw new Error('A voice session message exceeded the size limit.');
      socket.send(payload);
    },
    ready: opened, play: (data, mime) => playback?.play(data, mime), interrupt: () => playback?.interrupt(),
  }, rates);
  function releaseMicrophone() {
    microphoneRequest?.abort(); microphoneRequest = undefined;
    capture?.close(); capture = undefined;
    if (stream) { stopTracks(stream); stream = undefined; }
  }
  function finish(error?: Error) {
    if (stopped) return;
    adapter.flushUsage();
    stopped = true;
    clearTimeout(startup); clearTimeout(closeTimer);
    signal.removeEventListener('abort', abort);
    window.removeEventListener('pagehide', abort);
    releaseMicrophone();
    playback?.interrupt();
    if (audio && audio.state !== 'closed') void audio.close().catch(() => {});
    if (socket) { socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null; socket.close(1000); }
    const reason = error ?? new DOMException('Aborted', 'AbortError');
    closed(reason);
    lifetime.abort(reason);
    if (error) events.failure(error); else events.closed();
  }
  // Never pass through a WebSocket exception or close reason; the URL can contain a temporary credential.
  const failure = () => new Error(`${label} disconnected. Check the selected model and realtime settings.`);
  function run(action: () => void) {
    if (!stopped) try { action(); } catch (error) { finish(error instanceof Error ? error : failure()); }
  }
  signal.addEventListener('abort', abort, { once: true });
  window.addEventListener('pagehide', abort, { once: true });
  try {
    await Promise.race([cancelled, (async () => {
      if (setup.provider !== 'google') {
        const microphone = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } });
        if (lifetime.signal.aborted) { stopTracks(microphone); lifetime.signal.throwIfAborted(); }
        stream = microphone;
        if (!stream.getAudioTracks().length) throw new DOMException('No microphone was found.', 'NotFoundError');
      }
      const credential = await gateway.realtimeVoiceCredential(model, setup.tokenOptions, lifetime.signal);
      lifetime.signal.throwIfAborted();
      try { socket = new WebSocket(credential.url, credential.protocols); } catch { throw failure(); }
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => run(adapter.open);
      socket.onerror = socket.onclose = () => finish(stopping ? undefined : failure());
      socket.onmessage = ({ data }) => run(() => {
        const json = typeof data === 'string' ? data.length <= 512_000 ? data : undefined
          : data instanceof ArrayBuffer && data.byteLength <= 512_000 ? new TextDecoder().decode(data) : undefined;
        if (!json) throw failure();
        let event: unknown;
        try { event = JSON.parse(json); } catch { throw failure(); }
        adapter.receive(event);
      });
      await Promise.all([handshake, resumed]);
      lifetime.signal.throwIfAborted();
      if (stream) capture = await capturePcm(stream, voiceSampleRate(setup.input), lifetime.signal, lifetime.signal,
        pcm => run(() => { if (ready && !stopping) adapter.audio(encodeVoiceAudio(pcm, setup.input), pcm.byteLength); }));
      lifetime.signal.throwIfAborted();
      ready = true;
    })()]);
    clearTimeout(startup);
  } catch (error) {
    if (!stopped) finish(error instanceof Error ? error : failure());
    throw error;
  }
  const google = setup.provider === 'google';
  return {
    sendText: google ? adapter.sendText : undefined,
    sendVideo: google ? googleLiveVideo(adapter.video, () => ready && !stopping && !stopped && socket?.readyState === WebSocket.OPEN
      && socket.bufferedAmount < 256_000) : undefined,
    setMicrophone: google ? async (enabled, changed) => {
      if (stopped || stopping || !ready) return;
      function disable() {
        releaseMicrophone(); changed(false);
        run(() => adapter.endAudio());
      }
      if (!enabled) { disable(); return; }
      if (microphoneRequest || stream) return;
      const request = microphoneRequest = new AbortController();
      const micSignal = AbortSignal.any([lifetime.signal, request.signal]);
      changed(true);
      try {
        const microphone = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } });
        if (micSignal.aborted) { stopTracks(microphone); return; }
        stream = microphone;
        const track = stream.getAudioTracks()[0];
        if (!track) throw new Error('No microphone was found.');
        track.addEventListener('ended', () => { if (!micSignal.aborted) disable(); }, { once: true });
        const next = await capturePcm(stream, voiceSampleRate(setup.input), micSignal, micSignal,
          pcm => run(() => { if (!stopping && !micSignal.aborted) adapter.audio(encodeVoiceAudio(pcm, setup.input), pcm.byteLength); }));
        if (micSignal.aborted) { next.close(); return; }
        capture = next;
      } catch {
        if (!micSignal.aborted) { disable(); throw new Error('Microphone access is unavailable.'); }
      }
    } : undefined,
    manualTurn: () => run(adapter.manualTurn),
    toolResult: (id, value) => run(() => adapter.toolResult(id, value)),
    continueTools: (choice, end) => run(() => adapter.continueTools(choice, end)),
    comment: () => {}, // Client delegation belongs to OpenAI GPT Live only.
    stop: () => run(() => {
      if (stopping) return;
      stopping = true;
      releaseMicrophone();
      if (adapter.stop()) closeTimer = setTimeout(() => finish(), 1200); else finish();
    }),
  };
}
