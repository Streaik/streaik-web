import { GatewayError } from '@streaik/gateway';
import type { TogetherTranscriptionCredential, Transcript } from '@streaik/gateway';
import type { TranscriptionTurns } from './chatTranscriptionTurns';

type Capture = {
  signal: AbortSignal;
  stop: AbortSignal;
  ready: (setMuted: (muted: boolean) => void) => void;
  update: (transcript: Transcript, partial: string) => void;
};

export function togetherTranscript(update: Capture['update'], chat?: TranscriptionTurns) {
  const items = new Map<string, { partial: string; final?: string }>();
  let language: string | undefined;
  const publish = () => {
    const turns = [...items.values()];
    const partial = turns.map(item => item.partial.trim()).filter(Boolean).join(' ');
    if (chat) chat.preview(partial);
    else update({ text: turns.map(item => item.final?.trim()).filter(Boolean).join(' '), segments: [], language }, partial);
  };
  return {
    receive(event: Record<string, unknown>) {
      const { type, item_id: id, delta, transcript } = event;
      if (typeof id !== 'string' || !id || items.get(id)?.final !== undefined) return;
      if (type === 'conversation.item.input_audio_transcription.delta' && typeof delta === 'string') {
        // Together sends the full hypothesis for the item, not a suffix.
        items.set(id, { partial: delta });
      } else if (type === 'conversation.item.input_audio_transcription.completed' && typeof transcript === 'string') {
        items.set(id, { partial: '', final: transcript });
        if (typeof event.language === 'string' && event.language) language = event.language;
        if (transcript.trim()) chat?.turn(transcript.trim());
      } else return; // A failed segment is not a terminal call error.
      publish();
    },
    finish() {
      for (const item of items.values()) {
        if (item.final === undefined && item.partial.trim()) {
          item.final = item.partial;
          chat?.turn(item.final.trim());
        }
        item.partial = '';
      }
      publish();
    },
  };
}

function wait(target: EventTarget, event: string, signal: AbortSignal, ready: () => boolean) {
  return new Promise<void>((resolve, reject) => {
    const clear = () => { target.removeEventListener(event, done); signal.removeEventListener('abort', abort); };
    const done = () => { clear(); resolve(); };
    const abort = () => { clear(); reject(signal.reason); };
    target.addEventListener(event, done, { once: true });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else if (ready()) done();
  });
}

export function waitForTogetherIce(pc: RTCPeerConnection, signal: AbortSignal, timeoutMs = 3000) {
  return new Promise<void>((resolve, reject) => {
    const done = () => { clear(); resolve(); };
    const timer = setTimeout(done, timeoutMs);
    const clear = () => { clearTimeout(timer); pc.removeEventListener('icecandidate', candidate); signal.removeEventListener('abort', abort); };
    const abort = () => { clear(); reject(signal.reason); };
    const candidate = ({ candidate }: RTCPeerConnectionIceEvent) => {
      if (candidate && (candidate.type === 'srflx' || candidate.type === 'relay') && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(candidate.address ?? '')) done();
    };
    pc.addEventListener('icecandidate', candidate);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

export async function applyTogetherAnswer(response: Response, pc: RTCPeerConnection, signal: AbortSignal) {
  const invalid = () => new GatewayError('Together returned an invalid microphone session answer.');
  const type = response.headers.get('content-type')?.split(';')[0].trim();
  if (type === 'application/sdp') {
    const sdp = await response.text();
    signal.throwIfAborted();
    if (!sdp.startsWith('v=0') || sdp.length > 65_536) throw invalid();
    await pc.setRemoteDescription({ type: 'answer', sdp });
    return;
  }
  if (type !== 'application/x-ndjson' || !response.body) throw invalid();
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  let buffer = '', answered = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      buffer += value ?? '';
      const lines = buffer.split('\n');
      buffer = done ? '' : lines.pop() ?? '';
      if (buffer.length > 131_072) throw invalid();
      for (const line of lines) {
        if (!line.trim()) continue;
        if (line.length > 131_072) throw invalid();
        const frame = JSON.parse(line);
        if (frame?.type === 'answer' && !answered && typeof frame.sdp === 'string' && frame.sdp.startsWith('v=0') && frame.sdp.length <= 65_536) {
          await pc.setRemoteDescription({ type: 'answer', sdp: frame.sdp });
          answered = true;
        } else if (frame?.type === 'candidate' && answered && typeof frame.candidate === 'string' && frame.candidate) {
          await pc.addIceCandidate({ candidate: frame.candidate, sdpMid: frame.sdpMid, sdpMLineIndex: frame.sdpMLineIndex });
        } else if (frame?.type === 'done' && answered) return;
        else throw invalid();
      }
      if (done) break;
    }
    if (!answered) throw invalid();
  } finally {
    cancel();
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

export async function runTogetherTranscription(stream: MediaStream, issue: (signal: AbortSignal) => Promise<TogetherTranscriptionCredential>,
  events: Capture, turns?: TranscriptionTurns) {
  const failure = new AbortController(), closing = new AbortController();
  const signal = AbortSignal.any([events.signal, failure.signal]);
  const startup = AbortSignal.any([signal, events.stop, closing.signal, AbortSignal.timeout(25_000)]);
  const fail = () => failure.abort(new GatewayError('Together microphone transcription disconnected or failed.'));
  const track = stream.getAudioTracks()[0];
  if (!track) throw new GatewayError('No microphone audio track is available.');
  const pc = new RTCPeerConnection({ iceServers: [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }] });
  const transcript = togetherTranscript(events.update, turns);
  let channel: RTCDataChannel | undefined, disconnected: ReturnType<typeof setTimeout> | undefined;
  const connectionState = () => {
    clearTimeout(disconnected);
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') fail();
    else if (pc.connectionState === 'disconnected') disconnected = setTimeout(fail, 5000);
  };
  const message = ({ data }: MessageEvent) => {
    if (signal.aborted || typeof data !== 'string' || data.length > 1_000_000) return;
    let part: Record<string, unknown>;
    try { part = JSON.parse(data); } catch { return; }
    if (part?.type === 'error') fail();
    else if (part && typeof part === 'object') transcript.receive(part);
  };
  try {
    pc.addTrack(track, stream);
    channel = pc.createDataChannel('oai-events');
    channel.addEventListener('message', message);
    channel.addEventListener('close', fail);
    channel.addEventListener('error', fail);
    pc.addEventListener('connectionstatechange', connectionState);

    const offer = await pc.createOffer();
    const ice = waitForTogetherIce(pc, startup);
    // Observe rejection even if applying the offer fails first.
    void ice.catch(() => {});
    await pc.setLocalDescription(offer);
    await ice;
    const sdp = pc.localDescription?.sdp;
    if (!sdp || new TextEncoder().encode(sdp).length > 65_536) throw new GatewayError('Could not create a Together microphone session offer.');
    const connect = async () => {
      const { model, secret } = await issue(startup);
      return fetch('https://api.together.ai/v1/realtime/calls', { method: 'POST', body: sdp, signal: startup,
        redirect: 'error', credentials: 'omit', cache: 'no-store', headers: {
          Authorization: `Bearer ${secret}`, 'Content-Type': 'application/sdp', 'X-Together-Model': model,
          'WebRTC-Trickle': '1', Accept: 'application/x-ndjson',
        } });
    };
    let response = await connect();
    if (response.status === 401) {
      void response.body?.cancel().catch(() => {});
      response = await connect(); // Mint once more; never fall back to a long-lived key.
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new GatewayError('Together could not start the microphone session. Start again.');
    }
    void applyTogetherAnswer(response, pc, startup).catch(() => { if (!pc.remoteDescription && !startup.aborted) fail(); });
    const dataChannel = channel;
    await wait(dataChannel, 'open', startup, () => dataChannel.readyState === 'open');
    startup.throwIfAborted();
    events.ready(muted => { if (!signal.aborted && !events.stop.aborted) track.enabled = !muted; });
    await wait(events.stop, 'abort', signal, () => events.stop.aborted);
  } catch (error) {
    if (!events.stop.aborted || events.signal.aborted) throw error instanceof GatewayError ? error
      : new GatewayError('Could not connect the Together microphone session.');
  } finally {
    closing.abort();
    clearTimeout(disconnected);
    pc.removeEventListener('connectionstatechange', connectionState);
    channel?.removeEventListener('message', message);
    channel?.removeEventListener('close', fail);
    channel?.removeEventListener('error', fail);
    track.stop();
    channel?.close();
    pc.close();
    if (!events.signal.aborted) transcript.finish();
  }
}
