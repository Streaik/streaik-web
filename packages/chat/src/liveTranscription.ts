import { GatewayError, connectAddisScribe, googleLiveTranscriptionSetup, liveTranscriptionProvider, morphTranscriptionAudio, openAITranscriptionSocket } from '@streaik/gateway';
import { realtimeUsageMetadata, sumRealtimeUsage, usageCount, usageSnapshot } from '@streaik/gateway';
import type { ChatMessageMetadata, Gateway, Transcript, TranscriptSegment } from '@streaik/gateway';
import { assemblyAITranscript, deepgramTranscript, shihabTranscript } from './binaryTranscription';
import { giggyTranscription } from './giggyTranscription';
import { chatTranscriptionTurns, commitOnSilence } from './chatTranscriptionTurns';
import type { TranscriptionTurns } from './chatTranscriptionTurns';
import { getMicrophone, stopTracks } from './microphone';
import { googleLiveTranscriptionMeter } from './googleLiveTranscriptionPricing';
import { nativeTranscriptionProtocol, nativeTranscriptionSampleRate } from './nativeSocketTranscription';
import type { NativeTranscriptionProtocol } from './nativeSocketTranscription';
import { binaryNativeTranscription } from './binaryNativeTranscription';
import { runTogetherTranscription } from './togetherTranscription';
import { runKittenTranscription } from './kittenTranscription';
import { runBreadTranscription } from './breadTranscription.ts';
import { runMeetWave } from './meetWaveTranscription.ts';
import { commitTranscription, duudlagaTranscription, sadoTranscript } from './utteranceTranscription.ts';
import { fourHzTranscript } from './fourHzTranscript.ts';

type Update = (transcript: Transcript, partial: string) => void;
type EventData = Record<string, unknown>;
type Stop = { signal: AbortSignal; stop: AbortSignal; ready: () => void; update: Update; usage?: (metadata: ChatMessageMetadata) => void };
type Capture = Stop & { turnEvent?: (event: EventData) => void };

function record(input: unknown): EventData {
  return input && typeof input === 'object' ? input as EventData : {};
}

function readEvent(data: unknown): EventData {
  if (typeof data !== 'string') return {};
  try { return record(JSON.parse(data)); } catch { return {}; }
}

function wait(target: EventTarget, name: string, signal: AbortSignal, ready = () => false): Promise<void> {
  return new Promise((resolve, reject) => {
    function clear() { target.removeEventListener(name, done); signal.removeEventListener('abort', abort); }
    function done() { clear(); resolve(); }
    function abort() { clear(); reject(signal.reason); }
    target.addEventListener(name, done, { once: true });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else if (ready()) done();
  });
}

function untilStop(stop: AbortSignal, signal: AbortSignal) {
  return wait(stop, 'abort', signal, () => stop.aborted);
}

function pcmBase64(bytes: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

export async function runMicrophone(gateway: Gateway, model: string, options: Parameters<Gateway['liveTranscriptionCredential']>[1],
  callbacks: Omit<Stop, 'ready'> & { ready: (setMuted: (muted: boolean) => void, drainUsage?: boolean) => void }, turns?: TranscriptionTurns,
  pricing?: { input: number; output: number }) {
  const { signal } = callbacks;
  // Custom chat plays locally generated speech, not just remote WebRTC audio.
  const stream = await getMicrophone(signal, turns ? { channelCount: 1, echoCancellation: { ideal: 'all' } } : undefined);
  const release = () => stopTracks(stream);
  signal.addEventListener('abort', release, { once: true });
  try {
    signal.throwIfAborted();
    const guardedTurns: TranscriptionTurns | undefined = turns && {
      speechStarted: () => { if (!signal.aborted && !callbacks.stop.aborted) turns.speechStarted?.(); },
      preview: text => { if (!signal.aborted && !callbacks.stop.aborted) turns.preview(text); },
      turn: text => { if (!signal.aborted && !callbacks.stop.aborted) turns.turn(text); },
    };
    const provider = liveTranscriptionProvider(model);
    const native = typeof options === 'string' ? undefined : options?.native;
    if (provider === 'openai' || provider === 'morph') return await runOpenAICompatible(gateway, model, options, stream, callbacks, guardedTurns, provider);
    if (provider === 'kittenml') return await runKittenTranscription(stream, async startup => {
      const credential = await gateway.liveTranscriptionCredential(model, options, startup);
      if (credential.provider !== 'kittenml') throw new GatewayError('Unexpected microphone session provider.');
      return credential.secret;
    }, callbacks, guardedTurns);
    if (provider === 'together') return await runTogetherTranscription(stream, async startup => {
      const credential = await gateway.liveTranscriptionCredential(model, options, startup);
      if (credential.provider !== 'together') throw new GatewayError('Unexpected microphone session provider.');
      return credential;
    }, callbacks, guardedTurns);
    const config = provider === 'gladia' && turns ? { ...(typeof options === 'string' ? { language: options } : options), chatTurns: true } : options;
    const credential = await gateway.liveTranscriptionCredential(model, config, AbortSignal.any([signal, AbortSignal.timeout(20_000),
      ...(provider === 'speechall' ? [callbacks.stop] : [])]));
    signal.throwIfAborted();
    const events: Capture = { ...callbacks, turnEvent: guardedTurns && chatTranscriptionTurns(credential.provider, guardedTurns),
      ready: () => callbacks.ready(muted => {
        if (signal.aborted || callbacks.stop.aborted) return;
        // Disabled tracks produce silence for both WebRTC and PCM capture, without disconnecting.
        for (const track of stream.getAudioTracks()) track.enabled = !muted;
      }, credential.provider === 'reson8' || credential.provider === 'fourhz' || credential.provider === 'shihab' || credential.provider === 'vatistech' || credential.provider === 'meetwave' ||
        credential.provider === 'duudlaga' || credential.provider === 'voicelab' || credential.provider === 'sado') };
    if (credential.provider === 'openai' || credential.provider === 'morph' || credential.provider === 'together' || credential.provider === 'kittenml') throw new GatewayError('Unexpected microphone session provider.');
    if (credential.provider === 'duudlaga' || credential.provider === 'voicelab' || credential.provider === 'sado') {
      const language = typeof options === 'string' ? options : options?.language;
      if (credential.provider === 'sado') await runSado(stream, credential.config, events, guardedTurns, (sdp, signal) =>
        gateway.agentVoiceSession(model, sdp, signal, { language, diarization_ms: typeof native?.diarization_ms === 'number' ? native.diarization_ms : 0 }));
      else await nativeSocket(stream, events, credential.provider === 'duudlaga'
        ? duudlagaTranscription(credential, native?.languages ?? language, events.update, guardedTurns)
        : commitTranscription(credential, language, events.update, guardedTurns));
    } else if (credential.provider === 'meetwave') {
      await runMeetWave(stream, model, options, gateway, credential, events, guardedTurns, capturePcm);
    } else if (credential.provider === 'speechall') {
      await speechallSocket(stream, credential.url, credential.secret, events);
    } else if (credential.provider === 'ticketed-binary') {
      await ticketedBinarySocket(stream, credential.url, events);
    } else if (credential.provider === 'addisai') {
      await runAddisScribe(stream, credential, events);
    } else if (credential.provider === 'breadtts') {
      const language = typeof options === 'string' ? options : options?.language;
      await runBreadTranscription(stream, credential, language, events, guardedTurns, capturePcm);
    } else if (credential.provider === 'google') {
      await google(stream, credential.url, { ...native, ...googleLiveTranscriptionSetup(model, typeof options === 'string' ? options : options?.google ?? options?.language) }, events,
        model === 'google/gemini-transcribe-live-1' && !turns ? pricing : undefined);
    } else if (credential.provider === 'giggy') {
      const language = typeof options === 'string' ? options : options?.language;
      await nativeSocket(stream, events, giggyTranscription(credential.url, credential.secret, language, native, events.update));
    } else if (credential.provider === 'shihab') {
      const url = new URL(credential.url);
      if (model !== 'shihab/shihab-asr-v1' || url.origin !== 'wss://api.shihab.co.uk' || url.pathname !== '/v1/listen/stream'
          || url.username || url.password || url.hash || !/^sht_[\w.-]{1,4092}$/.test(credential.secret))
        throw new GatewayError('Invalid microphone session credential.');
      const endpointing = native?.endpointing ?? (turns ? 500 : 800);
      if (typeof endpointing !== 'number' || !Number.isInteger(endpointing) || endpointing < 300 || endpointing > 3000)
        throw new GatewayError('Endpointing must be 300–3000 ms.');
      url.searchParams.set('endpointing', String(endpointing));
      if (turns || native?.vad_events === true) url.searchParams.set('vad_events', 'true');
      if (native?.numerals === true) url.searchParams.set('numerals', 'true');
      const tags = Array.isArray(native?.tag) ? native.tag : native?.tag ? [native.tag] : [];
      if (tags.length > 5 || tags.some(tag => typeof tag !== 'string')) throw new GatewayError('Expected up to five tags.');
      for (const tag of tags) url.searchParams.append('tag', String(tag));
      await binarySocket(stream, url.href, events, {
        name: 'Shihab', subprotocols: ['token', credential.secret], stop: 'CloseStream', terminal: 'Finished', finalize: true, keepAlive: true,
        message: shihabTranscript(events.update, events.turnEvent, events.usage),
      });
    } else if (credential.provider === 'deepgram') {
      const url = new URL(credential.url);
      if (turns) url.searchParams.set('endpointing', '500');
      await binarySocket(stream, url.href, events, {
        name: 'Deepgram', subprotocols: ['bearer', credential.secret], stop: 'CloseStream', terminal: 'Metadata', message: events.turnEvent ?? deepgramTranscript(events.update),
      });
    } else if (credential.provider === 'fourhz') {
      await binarySocket(stream, credential.url, events, {
        name: '4Hz', begin: 'Begin', stop: 'Terminate', terminal: 'Termination', frameSamples: 8000, minBytes: 16000, drainMs: 70000,
        validateBegin: event => event.model == null || event.model === model.split('/')[1],
        afterBegin: typeof native?.reject_background_speech === 'boolean'
          ? { type: 'UpdateConfiguration', reject_background_speech: native.reject_background_speech } : undefined,
        message: fourHzTranscript(events.update, guardedTurns, events.usage),
      });
    } else if (credential.provider === 'assemblyai') {
      await binarySocket(stream, credential.url, events, {
        name: 'AssemblyAI', begin: 'Begin', stop: 'Terminate', terminal: 'Termination', minBytes: 640, message: events.turnEvent ?? assemblyAITranscript(events.update),
        validateBegin: event => { const applied = record(event.configuration).model; return applied == null || applied === model.slice('assemblyai/'.length); },
      });
    } else if (credential.provider === 'aquavoice' || credential.provider === 'reson8' || credential.provider === 'plotweaver' || credential.provider === 'vatistech' || credential.provider === 'elevenlabs' || credential.provider === 'soniox' || credential.provider === 'mistral' ||
      credential.provider === 'deepl' || credential.provider === 'palabraai' || credential.provider === 'fishaudio' || credential.provider === 'voicemaker' || credential.provider === 'aircapsai') {
      const language = typeof options === 'string' ? options : options?.language;
      await nativeSocket(stream, events, nativeTranscriptionProtocol(credential, model, language, { update: events.update, turns: guardedTurns }, native));
    } else if (credential.provider === 'speechmatics' || credential.provider === 'smallestai' || credential.provider === 'cartesia') {
      const language = typeof options === 'string' ? options : options?.language;
      await nativeSocket(stream, events, binaryNativeTranscription(credential, model, language, events.update, guardedTurns, native));
    } else await gladia(stream, credential.url, events);
  } finally { signal.removeEventListener('abort', release); release(); }
}

async function speechallSocket(stream: MediaStream, url: string, token: string, events: Stop) {
  const disconnected = new AbortController();
  const signal = AbortSignal.any([events.signal, events.stop, disconnected.signal]);
  const startup = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  const failure = () => new GatewayError('Speechall microphone transcription disconnected or failed.');
  let socket: WebSocket;
  try { socket = new WebSocket(url, ['speechall.streaming.v1', `sa-stream.${token}`]); } catch { throw failure(); }
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  const fail = () => disconnected.abort(failure());
  const message = (event: MessageEvent) => {
    if (signal.aborted || typeof event.data !== 'string') return;
    if (event.data.length > 1_000_000) { fail(); return; }
    let value: unknown;
    try { value = JSON.parse(event.data); } catch { value = { text: event.data }; }
    const text = record(value).text;
    if (typeof text === 'string') events.update({ text: '', segments: [] }, text);
  };
  socket.addEventListener('message', message);
  socket.addEventListener('close', fail);
  socket.addEventListener('error', fail);
  try {
    await wait(socket, 'open', startup, () => socket.readyState === WebSocket.OPEN);
    capture = await capturePcm(stream, 16000, signal, startup, bytes => {
      if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount + bytes.byteLength > 128_000) { fail(); return; }
      try { socket.send(bytes); } catch { fail(); }
    }, 1600, true);
    events.ready();
    await untilStop(events.stop, signal);
  } catch (error) {
    if (disconnected.signal.aborted) throw disconnected.signal.reason;
    if (!events.stop.aborted || events.signal.aborted) throw error;
  } finally {
    capture?.close();
    socket.removeEventListener('message', message);
    socket.removeEventListener('close', fail);
    socket.removeEventListener('error', fail);
    socket.close();
  }
}

export async function capturePcm(stream: MediaStream, rate: number, signal: AbortSignal, setup: AbortSignal, write: (bytes: ArrayBuffer) => void,
  frameSamples?: number, requireExactRate = false) {
  const audio = new AudioContext({ sampleRate: rate });
  const ready = new EventTarget();
  let source: MediaStreamAudioSourceNode | undefined;
  let pcm: AudioWorkletNode | undefined;
  let mute: GainNode | undefined;
  function close() {
    source?.disconnect();
    pcm?.port.close();
    pcm?.disconnect();
    mute?.disconnect();
    if (audio.state !== 'closed') void audio.close().catch(() => {});
  }
  try {
    if (requireExactRate && audio.sampleRate !== rate) throw new GatewayError(`Microphone capture requires ${rate} Hz audio.`);
    // Closing the context aborts capture setup as well as a running worklet.
    setup.addEventListener('abort', close, { once: true });
    setup.throwIfAborted();
    await audio.audioWorklet.addModule(new URL('./microphonePcm.worklet.js', import.meta.url));
    setup.throwIfAborted();
    source = audio.createMediaStreamSource(stream);
    pcm = new AudioWorkletNode(audio, 'streaik-microphone-pcm', { channelCount: 1, channelCountMode: 'explicit',
      ...(frameSamples === undefined ? {} : { processorOptions: { frameSamples } }) });
    mute = audio.createGain();
    mute.gain.value = 0;
    source.connect(pcm).connect(mute).connect(audio.destination);
    pcm.port.onmessage = event => {
      if (event.data === 'flushed') ready.dispatchEvent(new Event('flushed'));
      else if (!signal.aborted && event.data instanceof ArrayBuffer) write(event.data);
    };
    await audio.resume();
    setup.throwIfAborted();
    signal.addEventListener('abort', close, { once: true });
    return {
      async flush() {
        if (!pcm) return;
        const timeout = AbortSignal.timeout(300);
        const flushed = wait(ready, 'flushed', AbortSignal.any([signal, timeout]));
        pcm.port.postMessage('stop');
        await flushed.catch(error => { if (!timeout.aborted || signal.aborted) throw error; });
      },
      close() { signal.removeEventListener('abort', close); close(); },
    };
  } catch (error) {
    close();
    throw error;
  } finally { setup.removeEventListener('abort', close); }
}

async function runAddisScribe(stream: MediaStream, credential: Extract<Awaited<ReturnType<Gateway['liveTranscriptionCredential']>>, { provider: 'addisai' }>, events: Capture) {
  const { session, speakers } = credential;
  const { signal, stop, update } = events;
  const snapshot = (data: EventData, committed: Transcript['segments'] = []): Transcript => {
    const segments = Array.isArray(data.segments) ? data.segments.flatMap(value => {
      const { text, start, end, speaker } = record(value);
      return typeof text === 'string' && typeof start === 'number' && typeof end === 'number' ?
        [{ text, startSecond: start, endSecond: end, ...(typeof speaker === 'number' && { speaker: String(speaker) }) }] : [];
    }) : committed;
    return { text: typeof data.text === 'string' ? data.text : segments.map(segment => segment.text).join(' '), segments,
      language: session.language, ...(typeof data.seconds === 'number' && { durationInSeconds: data.seconds }),
      ...(record(data.usage).settled === true && { providerMetadata: { addisai: { request_id: session.requestId, response: data, usage: data.usage } } }) };
  };
  if (speakers) {
    // SDK 0.15 rejects the documented transcript.segment preview event.
    const committed: Transcript['segments'] = [];
    return nativeSocket(stream, events, {
      name: 'Addis Scribe', url: session.websocketUrl, waitsForReady: true,
      open: send => send({ type: 'session.authenticate', token: session.token }), audio: (bytes, send) => send(bytes),
      end: send => { send({ type: 'audio.finish' }); return false; },
      receive(event) {
        if (event.type === 'session.created' && event.sample_rate === 16000 && event.format === 'pcm_s16le') return 'ready';
        if (event.type === 'transcript.segment') committed.push(...snapshot(event).segments);
        if (event.type === 'transcript.partial' || event.type === 'transcript.segment')
          update(snapshot({}, committed), typeof event.uncommitted === 'string' ? event.uncommitted : '');
        if (event.type === 'transcript.completed' && record(record(event.data).usage).settled === true) {
          update(snapshot(record(event.data), committed), ''); return 'done';
        }
        if (event.type === 'error') throw new Error('Addis Scribe error');
      },
    });
  }
  const wire = await connectAddisScribe(session, signal);
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  const failure = new AbortController();
  const active = AbortSignal.any([signal, failure.signal]);
  const consume = async () => {
    for await (const event of wire) {
      if (event.type === 'transcript.partial' && typeof event.text === 'string') update(snapshot({}), event.text);
      if (event.type === 'transcript.completed') update(snapshot(record(event.data)), '');
    }
  };
  const done = consume();
  void done.catch(error => failure.abort(error));
  try {
    if (wire.completion) return await done;
    capture = await capturePcm(stream, 16000, active, AbortSignal.any([active, AbortSignal.timeout(15_000)]), bytes => {
      try { wire.sendAudio(new Uint8Array(bytes)); } catch (error) { failure.abort(error); }
    });
    events.ready();
    await Promise.race([done, untilStop(stop, active)]);
    if (!wire.completion) {
      await capture.flush();
      capture.close();
      wire.finish();
      await Promise.race([done, wait(new EventTarget(), 'timeout', AbortSignal.any([active, AbortSignal.timeout(20_000)]))]);
    }
  } catch (error) {
    if (signal.aborted) throw error;
    throw new GatewayError(`Addis Scribe did not confirm completion. Recover with request ID ${session.requestId}.`);
  } finally { capture?.close(); wire.close(); }
}

async function runSado(stream: MediaStream, config: RTCConfiguration, events: Stop, turns: TranscriptionTurns | undefined,
  exchange: (offer: string, signal: AbortSignal) => Promise<string>) {
  const failure = new AbortController();
  const signal = AbortSignal.any([events.signal, failure.signal]);
  const startup = AbortSignal.any([signal, events.stop, AbortSignal.timeout(25_000)]);
  const pc = new RTCPeerConnection(config);
  const done = new AbortController();
  const fail = () => { if (!done.signal.aborted) failure.abort(new GatewayError('VoiceLab live transcription disconnected.')); };
  try {
    const track = stream.getAudioTracks()[0];
    const sender = pc.addTrack(track, stream);
    const opus = RTCRtpSender.getCapabilities('audio')?.codecs.filter(c => c.mimeType.toLowerCase() === 'audio/opus');
    if (!opus?.length) throw new GatewayError('Sado requires Opus.');
    pc.getTransceivers().find(t => t.sender === sender)?.setCodecPreferences(opus);
    const channel = pc.createDataChannel('transcript', { ordered: true });
    const receive = sadoTranscript(events.update, turns);
    channel.onerror = channel.onclose = fail;
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') fail(); };
    channel.onmessage = ({ data }) => {
      if (signal.aborted || done.signal.aborted) return;
      try {
        const packet = JSON.parse(data);
        if (packet.type === 'done') done.abort();
        else if (packet.type === 'error' && packet.code !== 'session_limit_reached') fail();
        else receive(packet);
      } catch { fail(); }
    };
    await pc.setLocalDescription(await pc.createOffer());
    while (pc.iceGatheringState !== 'complete') await wait(pc, 'icegatheringstatechange', startup);
    startup.throwIfAborted();
    const offer = pc.localDescription?.sdp;
    if (!offer || new TextEncoder().encode(offer).length > 24576) throw new GatewayError('Invalid Sado offer.');
    const answer = await exchange(offer, startup);
    startup.throwIfAborted();
    await pc.setRemoteDescription({ type: 'answer', sdp: answer });
    await wait(channel, 'open', startup, () => channel.readyState === 'open');
    events.ready();
    await untilStop(AbortSignal.any([events.stop, done.signal]), signal);
    if (!done.signal.aborted) {
      track.stop();
      channel.send(JSON.stringify({ type: 'finish' }));
      await untilStop(done.signal, AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
    }
  } finally { done.abort(); pc.close(); }
}

async function nativeSocket(stream: MediaStream, events: Stop, protocol: NativeTranscriptionProtocol) {
  const failure = new AbortController();
  const signal = AbortSignal.any([events.signal, failure.signal]);
  const startup = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  const problem = () => new GatewayError(`${protocol.name} microphone transcription disconnected or failed.` +
    (protocol.retryAfterSeconds === undefined ? '' : ` Retry after ${protocol.retryAfterSeconds}s.`));
  const fail = () => failure.abort(problem());
  let socket: WebSocket;
  try { socket = new WebSocket(protocol.url, protocol.subprotocols); } catch { throw problem(); }
  if (protocol.decode) socket.binaryType = 'arraybuffer';
  const changes = new EventTarget();
  let ready = !protocol.waitsForReady, stopping = false, finished = false;
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let interval: ReturnType<typeof setInterval> | undefined;
  function send(data: Record<string, unknown> | ArrayBuffer | string) {
    if (signal.aborted) return;
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 128_000) { fail(); return; }
    try { socket.send(data instanceof ArrayBuffer || typeof data === 'string' ? data : JSON.stringify(data)); } catch { fail(); }
  }
  function finish() { finished = true; changes.dispatchEvent(new Event('finished')); changes.dispatchEvent(new Event('ready')); }
  function message(event: MessageEvent) {
    if (signal.aborted || finished) return;
    try {
      const packet: unknown = protocol.decode ? protocol.decode(event.data) :
        typeof event.data === 'string' && event.data.length <= 4_000_000 ? JSON.parse(event.data) : null;
      if (!packet || typeof packet !== 'object' || Array.isArray(packet)) throw problem();
      const state = protocol.receive(packet as EventData, send, stopping);
      if (state === 'ready') { ready = true; changes.dispatchEvent(new Event('ready')); }
      if (state === 'done') finish();
    } catch { fail(); }
  }
  const closed = (event: CloseEvent) => {
    if (finished) return;
    if (stopping && protocol.finishOnNormalClose && event.code === 1000 && (protocol.drained?.() ?? true)) finish();
    else fail();
  };
  const stop = () => changes.dispatchEvent(new Event('finished'));
  socket.addEventListener('message', message);
  socket.addEventListener('close', closed);
  socket.addEventListener('error', fail);
  events.stop.addEventListener('abort', stop, { once: true });
  try {
    await wait(socket, 'open', startup, () => socket.readyState === WebSocket.OPEN);
    protocol.open?.(send);
    await wait(changes, 'ready', startup, () => ready || finished);
    if (finished) return;
    capture = await capturePcm(stream, nativeTranscriptionSampleRate, signal, startup, bytes => {
      try { protocol.audio(bytes, send); } catch { fail(); }
    }, protocol.frameSamples);
    startup.throwIfAborted();
    if (protocol.keepalive) interval = setInterval(() => protocol.keepalive?.(send), 10_000);
    events.ready();
    await wait(changes, 'finished', signal, () => events.stop.aborted || finished);
    if (finished) return;
    clearInterval(interval);
    await capture.flush();
    capture.close();
    capture = undefined;
    stopTracks(stream);
    signal.throwIfAborted();
    stopping = true;
    if (protocol.end(send)) finish();
    const drain = AbortSignal.timeout(protocol.drainMs ?? 10_000);
    await wait(changes, 'finished', AbortSignal.any([signal, drain]), () => finished).catch(error => {
      if (!drain.aborted || signal.aborted) throw error;
      if (protocol.drained?.()) return;
      throw new GatewayError(`${protocol.name} did not confirm the end of the microphone session.`);
    });
  } finally {
    events.stop.removeEventListener('abort', stop);
    clearInterval(interval);
    capture?.close();
    socket.removeEventListener('message', message);
    socket.removeEventListener('close', closed);
    socket.removeEventListener('error', fail);
    socket.close();
  }
}

async function binarySocket(stream: MediaStream, url: string, events: Stop, protocol: {
  name: string; subprotocols?: string[]; begin?: string; stop: string; terminal: string; minBytes?: number;
  finalize?: boolean; keepAlive?: boolean;
  validateBegin?: (event: EventData) => boolean;
  afterBegin?: EventData; frameSamples?: number; drainMs?: number;
  message: (event: EventData) => void;
}) {
  const failure = new AbortController();
  const signal = AbortSignal.any([events.signal, failure.signal]);
  const startup = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  const problem = () => new GatewayError(`${protocol.name} microphone transcription disconnected or failed.`);
  const fail = () => failure.abort(problem());
  let socket: WebSocket;
  try { socket = new WebSocket(url, protocol.subprotocols); } catch { throw problem(); }
  const changes = new EventTarget();
  let begun = !protocol.begin, stopping = false, finished = false;
  let timer: ReturnType<typeof setInterval> | undefined, lastSent = Date.now();
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  function send(payload: string | ArrayBuffer) {
    if (signal.aborted) return;
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 128_000) { fail(); return; }
    try { socket.send(payload); lastSent = Date.now(); } catch { fail(); }
  }
  const stopMessage = JSON.stringify({ type: protocol.stop });
  const closed = () => { if (!finished) fail(); };
  const message = (event: MessageEvent) => {
    if (signal.aborted || finished) return;
    const part = readEvent(event.data);
    if (part.type === 'Error' || part.type === 'error' || part.type === 'session.error' || part.error || part.err_code) { fail(); return; }
    if (!begun && part.type === protocol.begin) {
      if (protocol.validateBegin?.(part) === false) { fail(); return; }
      if (protocol.afterBegin) send(JSON.stringify(protocol.afterBegin));
      begun = true; changes.dispatchEvent(new Event('begin'));
    }
    if (!begun) return;
    if (part.type === protocol.terminal && !stopping) { if (protocol.finalize) fail(); return; }
    protocol.message(part);
    if (part.type === protocol.terminal) { finished = true; changes.dispatchEvent(new Event('finished')); }
  };
  socket.addEventListener('message', message);
  socket.addEventListener('close', closed);
  socket.addEventListener('error', fail);
  try {
    await wait(socket, 'open', startup, () => socket.readyState === WebSocket.OPEN);
    if (protocol.begin) await wait(changes, 'begin', startup, () => begun);
    if (protocol.keepAlive) timer = setInterval(() => {
      if (!stopping && Date.now() - lastSent >= 5000) send('{"type":"KeepAlive"}');
    }, 5000);
    capture = await capturePcm(stream, 16000, signal, startup, bytes => {
      if (protocol.minBytes && bytes.byteLength < protocol.minBytes) {
        // A flushed tail can be shorter than AssemblyAI's 20 ms minimum.
        const padded = new Uint8Array(protocol.minBytes);
        padded.set(new Uint8Array(bytes));
        send(padded.buffer);
      } else send(bytes);
    }, protocol.frameSamples, protocol.frameSamples != null || protocol.finalize);
    startup.throwIfAborted();
    events.ready();
    await untilStop(events.stop, signal);
    await capture.flush();
    capture.close();
    capture = undefined;
    stopTracks(stream);
    signal.throwIfAborted();
    stopping = true;
    if (protocol.finalize) send('{"type":"Finalize"}');
    send(stopMessage);
    const drain = AbortSignal.timeout(protocol.drainMs ?? 7000);
    await wait(changes, 'finished', AbortSignal.any([signal, drain]), () => finished).catch(error => {
      if (!drain.aborted || signal.aborted) throw error;
      throw new GatewayError(`${protocol.name} did not confirm the end of the microphone session.`);
    });
  } finally {
    clearInterval(timer);
    capture?.close();
    socket.removeEventListener('message', message);
    socket.removeEventListener('close', closed);
    socket.removeEventListener('error', fail);
    socket.close();
  }
}

/** G.711 μ-law from the same little-endian PCM frames used by the other socket transports. */
export function encodeTranscriptionMuLaw(bytes: ArrayBuffer): ArrayBuffer {
  const source = new DataView(bytes), encoded = new Uint8Array(bytes.byteLength >>> 1);
  for (let i = 0; i < encoded.length; i++) {
    const sample = source.getInt16(i * 2, true);
    const biased = Math.min(32635, Math.abs(sample)) + 132;
    const exponent = Math.max(0, 24 - Math.clz32(biased));
    encoded[i] = (~((sample < 0 ? 128 : 0) | (exponent << 4) | ((biased >>> (exponent + 3)) & 15))) & 255;
  }
  return encoded.buffer;
}

export function ticketedTranscript(update: Update) {
  const partial = new Map<string, string>();
  const settled = new Map<string, EventData>();
  let session: EventData | undefined, usage: EventData | undefined;
  return {
    get usage() { return usage; },
    apply(event: EventData) {
      const { item_id, text } = event;
      if (event.type === 'session.created') { session = event; return; }
      if (event.type === 'usage') {
        if (usage) return;
        usage = event;
        partial.clear();
      } else if (typeof item_id !== 'string' || typeof text !== 'string') return;
      else if (event.type === 'transcript.delta' && !settled.has(item_id)) partial.set(item_id, text);
      else if (event.type === 'transcript.completed') { partial.delete(item_id); settled.set(item_id, event); }
      else return;
      const final = [...settled.values()];
      update({ text: final.map(part => part.text).join(' '), segments: final.flatMap(part =>
        typeof part.text === 'string' && typeof part.start === 'number' && typeof part.end === 'number'
          ? [{ text: part.text, startSecond: part.start, endSecond: part.end, ...(typeof part.speaker === 'string' ? { speaker: part.speaker } : {}) }] : []),
      durationInSeconds: typeof usage?.audio_seconds === 'number' ? usage.audio_seconds : undefined,
      transcriptionResponse: { session, segments: final, usage } }, [...partial.values()].join(' '));
    },
  };
}

async function ticketedBinarySocket(stream: MediaStream, url: string, events: Stop) {
  const failure = new AbortController(), remote = new AbortController();
  const signal = AbortSignal.any([events.signal, failure.signal]);
  const startup = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  const stop = AbortSignal.any([events.stop, remote.signal]);
  const changes = new EventTarget();
  const transcript = ticketedTranscript(events.update);
  let format: { rate: number; mulaw: boolean } | undefined;
  let closed: number | undefined, remoteError = false;
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  const problem = () => new GatewayError('The microphone session could not connect or was disconnected. Start again.');
  let socket: WebSocket;
  try { socket = new WebSocket(url); } catch { throw problem(); }
  const close = (event: CloseEvent) => { closed = event.code; remote.abort(); changes.dispatchEvent(new Event('closed'));
    if (!format) failure.abort(new GatewayError(`The microphone session closed (${event.code}). Start again.`)); };
  const error = () => { if (!format) failure.abort(problem()); };
  const message = (event: MessageEvent) => {
    const data = readEvent(event.data);
    if (data.type === 'error') { remoteError = true; remote.abort(); if (!format) failure.abort(problem()); return; }
    if (!format && data.type === 'session.created') {
      if (data.channels !== 1 || !((data.encoding === 'pcm16' && data.sample_rate === 16000) || (data.encoding === 'mulaw' && data.sample_rate === 8000))) {
        failure.abort(new GatewayError('The microphone session returned an unsupported audio format.')); return;
      }
      format = { rate: data.sample_rate, mulaw: data.encoding === 'mulaw' };
      changes.dispatchEvent(new Event('ready'));
    }
    if (!format) return;
    transcript.apply(data);
    if (data.type === 'usage') remote.abort();
  };
  const send = (payload: string | ArrayBuffer) => {
    if (remote.signal.aborted || signal.aborted) return;
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 128_000) { failure.abort(problem()); return; }
    try { socket.send(payload); } catch { failure.abort(problem()); }
  };
  socket.addEventListener('close', close);
  socket.addEventListener('error', error);
  socket.addEventListener('message', message);
  try {
    await wait(changes, 'ready', startup, () => !!format);
    if (!format) throw problem();
    const { rate, mulaw } = format;
    capture = await capturePcm(stream, rate, signal, startup, bytes => send(mulaw ? encodeTranscriptionMuLaw(bytes) : bytes), rate / 10);
    events.ready();
    await untilStop(stop, signal);
    if (!remote.signal.aborted) await capture.flush();
    capture.close();
    capture = undefined;
    stopTracks(stream);
    if (!remote.signal.aborted) {
      send('{"type":"input_audio.commit"}');
      send('{"type":"session.close"}');
    }
    await wait(changes, 'closed', AbortSignal.any([signal, AbortSignal.timeout(7000)]), () => closed !== undefined);
    if (remoteError || (closed !== 1000 && closed !== 4409) || !transcript.usage)
      throw new GatewayError(`The microphone session ended before settling (${closed}). Start again.`);
  } finally {
    capture?.close();
    socket.removeEventListener('close', close);
    socket.removeEventListener('error', error);
    socket.removeEventListener('message', message);
    socket.close();
  }
}

const openAIRenewAfter = 55 * 60_000;
const openAIRenewRetryAfter = 20_000;
type OpenAIEvents = Pick<Capture, 'signal' | 'update' | 'turnEvent'> & { usageEvent?: (event: EventData) => void };
type OpenAITransport = {
  signal: AbortSignal;
  write?: (bytes: ArrayBuffer) => void;
  enableAudio?: (enabled: boolean) => void;
  finish: (drain: boolean) => Promise<void>;
  close: () => void;
};

async function openAIRenewalDue(stop: AbortSignal, signal: AbortSignal, at: number) {
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), Math.max(0, at - Date.now()));
  try {
    await untilStop(stop, AbortSignal.any([signal, timer.signal]));
    return false;
  } catch (error) {
    if (stop.aborted) return false;
    if (!timer.signal.aborted || signal.aborted) throw error;
    return true;
  } finally { clearTimeout(timeout); }
}

async function runOpenAICompatible(gateway: Gateway, model: string, options: Parameters<Gateway['liveTranscriptionCredential']>[1], stream: MediaStream,
  callbacks: Parameters<typeof runMicrophone>[3], turns: TranscriptionTurns | undefined, provider: 'openai' | 'morph') {
  const { signal, stop } = callbacks;
  const setup = AbortSignal.any([signal, stop]);
  const morph = provider === 'morph' ? morphTranscriptionAudio(typeof options === 'string' ? undefined : options?.native) : undefined;
  const socketMode = !!morph || openAITranscriptionSocket(model);
  const join = (a: string, b: string) => a && b ? `${a} ${b}` : a || b;
  let prefix = '', muted = false;
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let active: Awaited<ReturnType<typeof prepare>> | undefined;
  let finishing: Promise<void> | undefined;
  const measuredTurns: { item_id: string; content_index: number; usage: EventData }[][] = [];

  function withUsage(result: Transcript): Transcript {
    if (!measuredTurns.length) return result;
    const usage = sumRealtimeUsage(measuredTurns.flatMap(turns => turns.map(({ usage }) => realtimeUsageMetadata('openai', usage, {
      shape: 'openai', scope: 'transcription', model }).usage)));
    return { ...result, ...(usage.durationInSeconds !== undefined && { durationInSeconds: usage.durationInSeconds }),
      providerMetadata: { ...result.providerMetadata, openai: { usage, sessions: measuredTurns.map(turns => ({ turns: turns.slice() })) } } };
  }

  async function prepare() {
    setup.throwIfAborted();
    const credential = await gateway.liveTranscriptionCredential(model, options, AbortSignal.any([setup, AbortSignal.timeout(20_000)]));
    setup.throwIfAborted();
    if ((credential.provider !== 'openai' && credential.provider !== 'morph') || credential.provider !== provider)
      throw new GatewayError('Unexpected microphone session provider.');
    let text = '', partial = '', visible = false;
    let result: Transcript = { text: '', segments: [] };
    const queuedTurns: string[] = [];
    const seenUsage = new Set<string>();
    const samples: (typeof measuredTurns)[number] = [];
    const publish = () => { if (!signal.aborted) callbacks.update(withUsage({ ...result, text: join(prefix, text) }), partial); };
    const events: OpenAIEvents = { signal,
      update(transcript, interim) { result = transcript; text = transcript.text; partial = interim; if (visible) publish(); },
      usageEvent: provider === 'openai' ? event => {
        const usage = usageSnapshot(event.usage);
        const item_id = typeof event.item_id === 'string' ? event.item_id : typeof event.event_id === 'string' ? event.event_id : undefined;
        const content_index = usageCount(event.content_index) ?? 0;
        const key = JSON.stringify([item_id, content_index]);
        if (!usage || item_id === undefined || seenUsage.has(key)) return;
        seenUsage.add(key);
        if (turns) { callbacks.usage?.(realtimeUsageMetadata('openai', usage, { shape: 'openai', scope: 'transcription', model })); return; }
        if (!samples.length) measuredTurns.push(samples);
        samples.push({ item_id, content_index, usage });
        if (visible) publish();
      } : undefined,
      turnEvent: turns && chatTranscriptionTurns(provider, {
        preview(next) { partial = next; if (visible) turns.preview(next); },
        turn(next) { if (visible) turns.turn(next); else queuedTurns.push(next); },
      }),
    };
    const transport = credential.provider === 'morph' && morph
      ? await openAISocket(credential.secret, events, setup, { url: credential.url, manual: morph.turnDetection === null, rate: morph.rate })
      : socketMode ? await openAISocket(credential.secret, events, setup) : await openAI(stream, credential.secret, events, setup);
    // Secret expiry limits when a connection can be established, not the life of an open session.
    return { ...transport, renewAt: Date.now() + openAIRenewAfter, confirmed: () => text,
      reveal() {
        visible = true;
        if (turns) {
          for (const turn of queuedTurns.splice(0)) turns.turn(turn);
          turns.preview(partial);
        } else publish();
      },
    };
  }

  function finish() {
    const current = active;
    if (!current || finishing) return;
    finishing = (async () => {
      current.enableAudio?.(false);
      try { if (!turns && !current.signal.aborted) await capture?.flush(); }
      finally { capture?.close(); capture = undefined; stopTracks(stream); }
      await current.finish(!turns);
    })();
    // A user can stop while the previous session is still draining. Observe errors now, then await below.
    void finishing.catch(() => {});
  }

  try {
    active = await prepare();
    if (socketMode) {
      const startup = AbortSignal.any([setup, active.signal, AbortSignal.timeout(25_000)]);
      // Keep the same microphone and worklet through every socket change. Each frame goes to exactly one session.
      capture = await capturePcm(stream, morph?.rate ?? 24000, signal, startup, bytes => active?.write?.(bytes));
    }
    active.signal.throwIfAborted();
    setup.throwIfAborted();
    active.enableAudio?.(true);
    stop.addEventListener('abort', finish, { once: true });
    callbacks.ready(next => {
      if (setup.aborted) return;
      muted = next;
      for (const track of stream.getAudioTracks()) track.enabled = !muted;
      active?.enableAudio?.(!muted);
    });
    active.reveal();
    let renewAt = active.renewAt;
    if (morph) await untilStop(stop, active.signal);
    while (!morph && !stop.aborted && await openAIRenewalDue(stop, active.signal, renewAt)) {
      let next: typeof active;
      try { next = await prepare(); }
      catch {
        signal.throwIfAborted();
        if (stop.aborted) break;
        active.signal.throwIfAborted();
        // Keep transcribing on the current connection if credential creation or setup fails.
        renewAt = Date.now() + openAIRenewRetryAfter;
        continue;
      }
      if (setup.aborted || next.signal.aborted) {
        next.close();
        signal.throwIfAborted();
        if (stop.aborted) break;
        active.signal.throwIfAborted();
        renewAt = Date.now() + openAIRenewRetryAfter;
        continue;
      }
      const previous = active;
      previous.enableAudio?.(false);
      active = next;
      next.enableAudio?.(!muted);
      // The new connection receives audio immediately, but its results wait for the old tail.
      try { await previous.finish(true); }
      catch { signal.throwIfAborted(); } // Retain confirmed text even if the old session cannot finish its tail.
      finally { previous.close(); }
      prefix = join(prefix, previous.confirmed());
      next.reveal();
      renewAt = next.renewAt;
    }
    finish();
    await finishing;
  } finally {
    stop.removeEventListener('abort', finish);
    capture?.close();
    active?.close();
  }
}

async function finishOpenAI(changes: EventTarget, pending: () => boolean, signal: AbortSignal, timeout: number, name = 'OpenAI') {
  const drain = AbortSignal.timeout(timeout);
  const deadline = AbortSignal.any([signal, drain]);
  signal.throwIfAborted();
  try { while (pending()) await wait(changes, 'transcript', deadline); }
  catch (error) {
    if (!drain.aborted || signal.aborted) throw error;
    throw new GatewayError(`${name} did not finish the last microphone segment.`);
  }
}

async function openAISocket(secret: string, events: OpenAIEvents, setup: AbortSignal, morph?: { url: string; manual: boolean; rate: number }): Promise<OpenAITransport> {
  const failure = new AbortController();
  const signal = AbortSignal.any([events.signal, failure.signal]);
  const startup = AbortSignal.any([signal, setup, AbortSignal.timeout(25_000)]);
  const name = morph ? 'Morph' : 'OpenAI';
  const fail = () => failure.abort(new GatewayError(`${name} microphone transcription disconnected or failed.`));
  // Pass only the ephemeral client secret, in the provider's browser WebSocket subprotocol.
  const socket = new WebSocket(morph?.url ?? 'wss://api.openai.com/v1/realtime?intent=transcription', ['realtime', `openai-insecure-api-key.${secret}`]);
  const changes = new EventTarget();
  const turns = new Map<string, { partial: string; final?: string; usage?: Record<string, unknown> }>();
  const pending = new Set<string>();
  let bytesSent = 0;
  let awaitingCommit = 0;
  let turnFailure = false;
  let closed = false;
  const sendAudio = (bytes: ArrayBuffer) => {
    if (signal.aborted) return;
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 128_000) { fail(); return; }
    try {
      socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: pcmBase64(bytes) }));
      bytesSent += bytes.byteLength;
    } catch { fail(); }
  };
  function commit() {
    if (signal.aborted || !bytesSent || morph?.manual === false) return;
    try { socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' })); bytesSent = 0; awaitingCommit++; }
    catch { fail(); }
  }
  const write = events.turnEvent && morph?.manual !== false ? commitOnSilence(sendAudio, commit, morph?.rate) : sendAudio;
  const message = (event: MessageEvent) => {
    if (signal.aborted) return;
    const part = readEvent(event.data);
    const id = typeof part.item_id === 'string' ? part.item_id : '';
    const type = part.type;
    if (type === 'error' || type === 'conversation.item.input_audio_transcription.failed') {
      const code = record(part.error).code;
      if (!morph || (type === 'error' && !['rate_limit_exceeded', 'input_audio_buffer_commit_empty', 'audio_too_long'].includes(String(code)))) { fail(); return; }
      if (id) { pending.delete(id); turns.delete(id); }
      if (type === 'error' && awaitingCommit) awaitingCommit--;
      turnFailure ||= code !== 'input_audio_buffer_commit_empty';
      events.turnEvent?.(part);
      changes.dispatchEvent(new Event('transcript'));
      return;
    }
    if (type === 'input_audio_buffer.committed') {
      if (awaitingCommit) awaitingCommit--;
      if (turns.get(id)?.final === undefined) pending.add(id);
      // Dictation results can arrive out of order; commit events are in turn order.
      if (morph && !turns.has(id)) turns.set(id, { partial: '' });
    }
    if (type === 'conversation.item.input_audio_transcription.completed') { pending.delete(id); events.usageEvent?.(part); }
    if (events.turnEvent) events.turnEvent(part);
    else if (type === 'conversation.item.input_audio_transcription.delta' || type === 'conversation.item.input_audio_transcription.completed') {
      const turn = turns.get(id) ?? { partial: '' };
      if (type === 'conversation.item.input_audio_transcription.delta' && typeof part.delta === 'string' && turn.final === undefined) turn.partial += part.delta;
      if (type === 'conversation.item.input_audio_transcription.completed') events.usageEvent?.(part);
      if (type === 'conversation.item.input_audio_transcription.completed' && typeof part.transcript === 'string') {
        turn.final = part.transcript;
        turn.partial = '';
        if (morph && part.usage && typeof part.usage === 'object' && !Array.isArray(part.usage)) turn.usage = record(part.usage);
      }
      turns.set(id, turn);
      const usage = morph ? [...turns].flatMap(([item_id, turn]) => turn.usage ? [{ item_id, usage: turn.usage }] : []) : [];
      events.update({ text: [...turns.values()].map(turn => turn.final?.trim()).filter(Boolean).join(' '), segments: [],
        ...(usage.length ? { providerMetadata: { morph: { turns: usage } } } : {}) },
        [...turns.values()].map(turn => turn.partial.trim()).filter(Boolean).join(' '));
    }
    changes.dispatchEvent(new Event('transcript'));
  };
  function close() {
    if (closed) return;
    closed = true;
    events.signal.removeEventListener('abort', close);
    socket.removeEventListener('close', fail);
    socket.removeEventListener('error', fail);
    socket.removeEventListener('message', message);
    socket.close();
  }
  events.signal.addEventListener('abort', close, { once: true });
  socket.addEventListener('close', fail);
  socket.addEventListener('error', fail);
  socket.addEventListener('message', message);
  try {
    await wait(socket, 'open', startup, () => socket.readyState === WebSocket.OPEN);
    startup.throwIfAborted();
    return { signal, close, write, async finish(drain) {
      if (!drain) return;
      // The provider requires at least 100 ms in an explicitly committed buffer.
      if (!morph && bytesSent && bytesSent < 4800) sendAudio(new ArrayBuffer(4800 - bytesSent));
      commit();
      // Give VAD events for the final PCM frame time to arrive without appending billable silence.
      if (morph?.manual === false && bytesSent) await untilStop(AbortSignal.timeout(500), signal);
      await finishOpenAI(changes, () => awaitingCommit > 0 || pending.size > 0, signal, morph ? 15_000 : 10_000, name);
      if (turnFailure && ![...turns.values()].some(turn => turn.final !== undefined)) throw new GatewayError('Morph could not transcribe the microphone segment.');
    } };
  } catch (error) {
    close();
    throw error;
  }
}

async function openAI(stream: MediaStream, secret: string, events: OpenAIEvents, setup: AbortSignal): Promise<OpenAITransport> {
  const failure = new AbortController();
  const signal = AbortSignal.any([events.signal, failure.signal]);
  const startup = AbortSignal.any([signal, setup, AbortSignal.timeout(25_000)]);
  const fail = () => failure.abort(new GatewayError('OpenAI microphone transcription disconnected or failed.'));
  const pc = new RTCPeerConnection();
  const channel = pc.createDataChannel('oai-events');
  const changes = new EventTarget();
  const turns = new Map<string, { previous?: string; final?: string; partial: string }>();
  const pending = new Set<string>();
  const tracks: MediaStreamTrack[] = [];
  let speaking: string | undefined;
  let awaitingCommit = false;
  let commitId = '';
  let closed = false;
  function enableAudio(enabled: boolean) { for (const track of tracks) track.enabled = enabled; }
  function close() {
    if (closed) return;
    closed = true;
    events.signal.removeEventListener('abort', close);
    channel.removeEventListener('message', message);
    channel.removeEventListener('close', fail);
    channel.removeEventListener('error', fail);
    pc.removeEventListener('connectionstatechange', connectionState);
    for (const track of tracks) track.stop();
    channel.close();
    pc.close();
  }
  const connectionState = () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') fail(); };
  const message = (event: MessageEvent) => {
    if (signal.aborted) return;
    const part = readEvent(event.data);
    const id = typeof part.item_id === 'string' ? part.item_id : undefined;
    const type = part.type;
    if (type === 'error') {
      const error = record(part.error);
      if (awaitingCommit && error.event_id === commitId && error.code === 'input_audio_buffer_commit_empty') {
        awaitingCommit = false;
        if (speaking) pending.delete(speaking);
        speaking = undefined;
      } else fail();
    }
    if (id) {
      const turn = turns.get(id) ?? { partial: '' };
      if (type === 'input_audio_buffer.speech_started') { speaking = id; pending.add(id); }
      if (type === 'input_audio_buffer.committed') {
        awaitingCommit = false;
        if (!speaking || speaking === id) speaking = undefined;
        if (turn.final === undefined) pending.add(id);
        if (typeof part.previous_item_id === 'string') turn.previous = part.previous_item_id;
      }
      if (type === 'conversation.item.input_audio_transcription.delta' && typeof part.delta === 'string' && turn.final === undefined) {
        turn.partial += part.delta;
        pending.add(id);
      }
      if (type === 'conversation.item.input_audio_transcription.completed' && typeof part.transcript === 'string') {
        turn.final = part.transcript;
        turn.partial = '';
        pending.delete(id);
      }
      if (type === 'conversation.item.input_audio_transcription.failed') fail();
      turns.set(id, turn);
      const ordered: (typeof turn)[] = [];
      const seen = new Set<string>();
      function visit(key: string) {
        const value = turns.get(key);
        if (!value || seen.has(key)) return;
        seen.add(key);
        if (value.previous) visit(value.previous);
        ordered.push(value);
      }
      for (const key of turns.keys()) visit(key);
      if (!events.turnEvent) events.update({ text: ordered.flatMap(x => x.final?.trim() || []).join(' '), segments: [] },
        ordered.map(x => x.partial.trim()).filter(Boolean).join(' '));
    }
    if (!signal.aborted) events.turnEvent?.(part);
    changes.dispatchEvent(new Event('transcript'));
  };
  events.signal.addEventListener('abort', close, { once: true });
  pc.addEventListener('connectionstatechange', connectionState);
  channel.addEventListener('message', message);
  channel.addEventListener('close', fail);
  channel.addEventListener('error', fail);
  try {
    for (const source of stream.getAudioTracks()) {
      // A standby peer can negotiate without sending the same speech to both sessions.
      const track = source.clone();
      tracks.push(track);
      track.enabled = false;
      pc.addTrack(track);
    }
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const response = await fetch('https://api.openai.com/v1/realtime/calls', { method: 'POST', body: offer.sdp, signal: startup,
      redirect: 'error', credentials: 'omit', cache: 'no-store', headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/sdp' } });
    if (!response.ok) throw new GatewayError('OpenAI could not start the microphone session. Start again.');
    await pc.setRemoteDescription({ type: 'answer', sdp: await response.text() });
    await wait(channel, 'open', startup, () => channel.readyState === 'open');
    startup.throwIfAborted();
    return { signal, close, enableAudio, async finish(drain) {
      enableAudio(false);
      if (!drain) return;
      signal.throwIfAborted();
      if (speaking) {
        awaitingCommit = true;
        commitId = crypto.randomUUID();
        channel.send(JSON.stringify({ type: 'input_audio_buffer.commit', event_id: commitId }));
      }
      await finishOpenAI(changes, () => awaitingCommit || pending.size > 0, signal, 5000);
    } };
  } catch (error) {
    close();
    throw error;
  }
}

async function google(stream: MediaStream, url: string, setup: ReturnType<typeof googleLiveTranscriptionSetup>, events: Capture,
  pricing?: Parameters<typeof googleLiveTranscriptionMeter>[0]) {
  const failure = new AbortController();
  const signal = AbortSignal.any([events.signal, failure.signal]);
  const startup = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  const fail = () => failure.abort(new GatewayError('Google microphone transcription disconnected or failed.'));
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  const changes = new EventTarget();
  const decoder = new TextDecoder();
  const confirmed: string[] = [];
  const smart = setup.inputAudioTranscription.mode === 'SMART';
  const meter = googleLiveTranscriptionMeter(pricing);
  let language: string | undefined;
  const transcript = (cost?: number): Transcript => {
    const result = meter.measurements();
    return { text: confirmed.join(' '), segments: [], ...(language && { language }), providerMetadata: {
      ...(result.turns.length || result.pendingUsage ? { google: { ...result, usage: sumRealtimeUsage(result.turns.map(sample =>
        realtimeUsageMetadata('google', sample, { shape: 'google-live', scope: 'transcription' }).usage)) } } : {}),
      ...(cost !== undefined && { gateway: { cost } }),
    } };
  };
  let partial = '', setupReady = false, sentAudio = false, stopping = false, closedCleanly = false;
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  const close = () => ws.close();
  const closed = (event: CloseEvent) => {
    if (stopping && event.wasClean && event.code === 1000) {
      closedCleanly = true;
      changes.dispatchEvent(new Event('finished'));
    } else fail();
  };
  const message = (event: MessageEvent) => {
    const part = readEvent(event.data instanceof ArrayBuffer ? decoder.decode(event.data) : event.data);
    if (part.error) { fail(); return; }
    if (part.setupComplete && !setupReady) {
      setupReady = true;
      changes.dispatchEvent(new Event('setup'));
    }
    if (!setupReady || signal.aborted) return;
    const usage = meter.observe(part);
    if (events.turnEvent) {
      if (usage) events.usage?.(realtimeUsageMetadata('google', usage, { shape: 'google-live', scope: 'transcription', model: setup.model.replace(/^models\//, 'google/') }));
      events.turnEvent(part); return;
    }
    const content = record(part.serverContent);
    const finalPart = record(content.inputTranscription);
    const final = typeof finalPart.text === 'string' ? finalPart.text : smart && content.inputTranscription ? '' : undefined;
    const interim = record(content.interimInputTranscription).text;
    // Never consume modelTurn or outputTranscription as microphone input.
    if (final !== undefined) {
      if (smart) confirmed.splice(0, confirmed.length, final);
      else if (final.trim()) confirmed.push(final.trim());
      if (typeof finalPart.languageCode === 'string') language = finalPart.languageCode;
      partial = '';
    }
    if (typeof interim === 'string') partial = interim.trim();
    if (final !== undefined || typeof interim === 'string' || part.usageMetadata != null || usage) events.update(transcript(), partial);
  };
  events.signal.addEventListener('abort', close, { once: true });
  ws.addEventListener('message', message);
  ws.addEventListener('close', closed);
  ws.addEventListener('error', fail);
  try {
    await wait(ws, 'open', startup, () => ws.readyState === WebSocket.OPEN);
    ws.send(JSON.stringify({ setup }));
    await wait(changes, 'setup', startup, () => setupReady);
    capture = await capturePcm(stream, 16000, signal, startup, bytes => {
      if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 128_000) { fail(); return; }
      ws.send(JSON.stringify({ realtimeInput: { audio: { data: pcmBase64(bytes), mimeType: 'audio/pcm;rate=16000' } } }));
      sentAudio = true;
    });
    startup.throwIfAborted();
    events.ready();
    await untilStop(events.stop, signal);
    await capture.flush();
    capture.close();
    capture = undefined;
    stopTracks(stream);
    if (!sentAudio) return;
    signal.throwIfAborted();
    stopping = true;
    meter?.end();
    ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    // Input transcripts can arrive independently of turnComplete. Allow a bounded drain even if a turn already ended.
    const drain = AbortSignal.timeout(2500);
    await wait(changes, 'finished', AbortSignal.any([signal, drain]), () => closedCleanly).catch(error => {
      if (!drain.aborted || signal.aborted) throw error;
    });
    if (partial) throw new GatewayError('Google did not finish the last microphone segment.');
    const cost = meter?.finish();
    events.update(transcript(cost), '');
  } finally {
    capture?.close();
    events.signal.removeEventListener('abort', close);
    ws.removeEventListener('message', message);
    ws.removeEventListener('close', closed);
    ws.removeEventListener('error', fail);
    close();
  }
}

async function gladia(stream: MediaStream, url: string, events: Capture) {
  const failure = new AbortController();
  const signal = AbortSignal.any([events.signal, failure.signal]);
  const startup = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  const fail = () => failure.abort(new GatewayError('Gladia microphone transcription disconnected or failed.'));
  let ws: WebSocket;
  try { ws = new WebSocket(url); } catch { throw new GatewayError('Gladia could not open the microphone session.'); }
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let stopping = false, finished = false, ready = false;
  const changes = new EventTarget();
  const confirmed: TranscriptSegment[] = [];
  const finalized = new Set<string | number>();
  const close = () => { ws.close(); };
  const finish = () => { finished = true; changes.dispatchEvent(new Event('finished')); };
  const closed = () => { if (!finished) fail(); };
  const message = (event: MessageEvent) => {
    if (signal.aborted || finished) return;
    const part = readEvent(event.data);
    if (part.type === 'error') { fail(); return; }
    if (part.type === 'start_recording') { ready = true; changes.dispatchEvent(new Event('ready')); return; }
    if (part.type === 'end_session') {
      if (stopping) finish(); else fail();
      return;
    }
    const data = record(part.data);
    if (events.turnEvent) { if (!events.stop.aborted) events.turnEvent(part); return; }
    if (part.type !== 'transcript') return;
    const { text, start, end, speaker, language } = record(data.utterance);
    if (typeof text !== 'string') return;
    if (data.is_final === true) {
      const id = typeof data.id === 'string' ? data.id : typeof start === 'number' ? start : undefined;
      if (id !== undefined && finalized.has(id)) return;
      if (id !== undefined) finalized.add(id);
      confirmed.push({ text, startSecond: typeof start === 'number' ? start : 0,
        endSecond: typeof end === 'number' ? end : 0, speaker: typeof speaker === 'string' || typeof speaker === 'number' ? String(speaker) : undefined });
    }
    events.update({ text: confirmed.map(segment => segment.text.trim()).filter(Boolean).join(' '), segments: [...confirmed],
      language: typeof language === 'string' ? language : undefined }, data.is_final ? '' : text);
  };
  events.signal.addEventListener('abort', close, { once: true });
  ws.addEventListener('message', message);
  ws.addEventListener('close', closed);
  ws.addEventListener('error', fail);
  try {
    await wait(ws, 'open', startup, () => ws.readyState === WebSocket.OPEN);
    await wait(changes, 'ready', startup, () => ready);
    capture = await capturePcm(stream, 16000, signal, startup, bytes => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > 128_000) { fail(); return; }
      ws.send(bytes);
    });
    startup.throwIfAborted();
    events.ready();
    await untilStop(events.stop, signal);
    await capture.flush();
    capture.close();
    stopTracks(stream);
    signal.throwIfAborted();
    stopping = true;
    ws.send(JSON.stringify({ type: 'stop_recording' }));
    const drain = AbortSignal.timeout(7000);
    await wait(changes, 'finished', AbortSignal.any([signal, drain]), () => finished).catch(error => {
      if (!drain.aborted || signal.aborted) throw error;
      throw new GatewayError('Gladia did not confirm the end of the microphone session.');
    });
  } finally {
    capture?.close();
    events.signal.removeEventListener('abort', close);
    ws.removeEventListener('message', message);
    ws.removeEventListener('close', closed);
    ws.removeEventListener('error', fail);
    close();
  }
}
