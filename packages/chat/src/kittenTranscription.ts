import { GatewayError, type Transcript } from '@streaik/gateway';
import type { TranscriptionTurns } from './chatTranscriptionTurns';

type Capture = {
  signal: AbortSignal;
  stop: AbortSignal;
  ready: (mute: (muted: boolean) => void) => void;
  update: (result: Transcript, partial: string) => void;
};
type Frame = Record<string, unknown>;
const text = (value: unknown) => typeof value === 'string' ? value : undefined;

export function kittenTranscript(update: Capture['update'], chat?: TranscriptionTurns) {
  const turns = new Map<string, { event: Frame; value: string; final: boolean }>();
  let requestId: string | undefined, speaking = false;
  const error = (reason: string) => new GatewayError(`${reason}${requestId ? ` (${requestId})` : ''}`);
  const pending = () => speaking || [...turns.values()].some(t => !t.final);
  return {
    receive(event: Frame) {
      if (typeof event.request_id === 'string' && /^[\w.-]{1,160}$/.test(event.request_id)) requestId = event.request_id;
      if (event.type === 'error' || event.type === 'conversation.item.input_audio_transcription.failed') throw error('KittenML transcription failed.');
      if (event.type === 'input_audio_buffer.speech_started') { speaking = true; chat?.speechStarted?.(); }
      const final = event.type === 'conversation.item.input_audio_transcription.completed';
      if (!final && event.type !== 'conversation.item.input_audio_transcription.delta') return false;
      const id = text(event.item_id);
      if (!id || turns.get(id)?.final) return false;
      const value = final ? text(event.transcript) ?? text(event.clean_text) ?? '' : text(event.clean_text) ?? turns.get(id)?.value ?? '';
      turns.set(id, { event, value, final }); // Snapshots can revise earlier text, even with an empty delta.
      if (final) speaking = false;
      const items = [...turns.values()];
      const joined = (done: boolean) => items.filter(t => t.final === done).map(t => t.value.trim()).filter(Boolean).join(' ');
      if (chat) {
        chat.preview(joined(false));
        if (final && value.trim()) chat.turn(value.trim());
      } else update({ text: joined(true), segments: [], language: text(event.language),
        providerMetadata: { kittenml: { request_id: requestId, turns: items.map(t => t.event) } } }, joined(false));
      return final && !pending();
    },
    finish() {
      if (pending()) throw error('KittenML transcription incomplete.');
      if (![...turns.values()].some(t => t.value.trim())) throw error('No speech detected.');
    },
  };
}

function wait(target: EventTarget, name: string, ready: () => boolean, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const check = () => {
      if (!signal.aborted && !ready()) return;
      target.removeEventListener(name, check);
      signal.removeEventListener('abort', check);
      if (signal.aborted) reject(signal.reason); else resolve();
    };
    target.addEventListener(name, check);
    signal.addEventListener('abort', check);
    check();
  });
}

export async function runKittenTranscription(stream: MediaStream, issue: (signal: AbortSignal) => Promise<string>,
  capture: Capture, chat?: TranscriptionTurns) {
  const { signal, stop } = capture;
  const transcript = kittenTranscript(capture.update, chat);
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });
  const closed = new AbortController();
  const lifetime = AbortSignal.any([signal, closed.signal]);
  const startup = AbortSignal.any([lifetime, stop, AbortSignal.timeout(30_000)]);
  let channel: RTCDataChannel | undefined, timer: ReturnType<typeof setTimeout> | undefined, stopping = false;
  const mute = (muted: boolean) => { for (const track of stream.getAudioTracks()) track.enabled = !muted && !stopping; };
  const close = () => {
    stopping = true;
    mute(true);
    if (channel?.readyState === 'open') {
      try { channel.send(JSON.stringify({ type: 'session.close' })); } catch { closed.abort(); }
    }
    timer = setTimeout(() => closed.abort(), 8_000);
  };
  try {
    startup.throwIfAborted();
    for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
    channel = pc.createDataChannel('oai-events');
    const fail = () => closed.abort(new GatewayError('KittenML microphone connection failed.'));
    channel.onerror = fail;
    channel.onclose = () => stopping ? closed.abort() : fail();
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') fail(); };
    channel.onmessage = ({ data }) => {
      if (lifetime.aborted) return;
      try {
        const event: Frame = JSON.parse(data);
        if (transcript.receive(event) && stopping) closed.abort();
        // session.closed is not a transcript. Allow outstanding final events to arrive.
      } catch (e) { closed.abort(e instanceof GatewayError ? e : new GatewayError('Invalid KittenML transcription event.')); }
    };
    await pc.setLocalDescription(await pc.createOffer());
    await wait(pc, 'icegatheringstatechange', () => pc.iceGatheringState === 'complete', startup);
    const sdp = pc.localDescription?.sdp;
    if (!sdp) throw new GatewayError('Missing microphone offer.');
    for (let attempt = 0; ; attempt++) {
      startup.throwIfAborted();
      const secret = await issue(startup);
      startup.throwIfAborted();
      const response = await fetch('https://api.kittenml.com/v1/realtime/calls', {
        method: 'POST', body: sdp, headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/sdp' },
        signal: startup, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      });
      if (response.status === 429 && attempt < 3) {
        await response.body?.cancel();
        const delay = AbortSignal.timeout(500 * 2 ** attempt + Math.floor(Math.random() * 250));
        await wait(delay, 'abort', () => delay.aborted, startup);
        continue;
      }
      if (!response.ok) throw new GatewayError(`KittenML signaling failed (${response.status}).`);
      const answer = await response.text();
      startup.throwIfAborted();
      if (!answer.startsWith('v=0') || answer.length > 65536) throw new GatewayError('Invalid microphone session answer.');
      await pc.setRemoteDescription({ type: 'answer', sdp: answer });
      break;
    }
    await wait(channel, 'open', () => channel?.readyState === 'open', startup);
    stop.addEventListener('abort', close, { once: true });
    capture.ready(mute);
    await wait(closed.signal, 'abort', () => closed.signal.aborted, signal);
    if (closed.signal.reason instanceof GatewayError) throw closed.signal.reason;
    transcript.finish();
  } finally {
    stop.removeEventListener('abort', close);
    clearTimeout(timer);
    closed.abort();
    if (channel) {
      channel.onmessage = channel.onclose = channel.onerror = null;
      channel.close();
    }
    pc.onconnectionstatechange = null;
    pc.close(); // runMicrophone owns the tracks and stops them in its finally block.
  }
}
