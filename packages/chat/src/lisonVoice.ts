import { GatewayError, type Gateway } from '@streaik/gateway';
import { capturePcm } from './liveTranscription';
import { getMicrophone, stopTracks } from './microphone';
import { voicePlayback } from './socketVoiceAudio';
import type { RealtimeSettings } from './realtimeSettings';
import type { VoiceCallbacks, VoiceSession } from './voiceConversation';

export function lisonStart({ agent_id, version_id, language = 'auto' }: RealtimeSettings['voicelab'] = {}) {
  if (!!agent_id !== !!version_id) throw new GatewayError('Select both agent and version.');
  return { type: 'session.start', language, ...(agent_id ? { agent_id, version_id } : { builtin_agent_id: 'voicelab-support' }) };
}

export async function startLison(gateway: Gateway, model: string, signal: AbortSignal, events: VoiceCallbacks,
  settings: RealtimeSettings['voicelab']): Promise<VoiceSession> {
  const start = lisonStart(settings);
  const lifetime = new AbortController();
  const setup = AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(25000)]);
  const failure = () => new GatewayError('VoiceLab live session failed.');
  let mic: MediaStream | undefined, ws: WebSocket | undefined, context: AudioContext | undefined;
  let playback: ReturnType<typeof voicePlayback> | undefined, capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let started = false, muted = false, pause: ReturnType<typeof setTimeout> | undefined;
  const rows = new Map<string, { id: string; text: string }>();
  const stop = () => finish(false, true), fail = () => finish(true);
  function finish(error: boolean, local = false) {
    if (lifetime.signal.aborted) return;
    signal.removeEventListener('abort', stop);
    clearTimeout(pause);
    lifetime.abort(); capture?.close(); playback?.interrupt();
    if (mic) stopTracks(mic);
    if (context) void context.close().catch(() => {});
    if (ws) {
      ws.onclose = ws.onerror = ws.onmessage = null;
      if (local && started && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'session.end' }));
      ws.close();
    }
    if (error) events.failure(failure()); else events.closed();
  }
  signal.addEventListener('abort', stop, { once: true });
  try {
    mic = await getMicrophone(setup, { channelCount: 1, echoCancellation: true });
    context = new AudioContext(); await context.resume();
    playback = voicePlayback(context, { type: 'audio/pcm', rate: 24000 });
    capture = await capturePcm(mic, 16000, lifetime.signal, setup, bytes => {
      if (!started || muted || !ws || ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > 128000) return fail();
      ws.send(bytes);
    }, 640, true);
    const ticket = await gateway.providerVoiceCredential(model, {}, setup);
    setup.throwIfAborted();
    if (ticket.provider !== 'voicelab') throw failure();
    const url = new URL(ticket.url); url.searchParams.set('ticket', ticket.token);
    const socket = ws = new WebSocket(url); socket.binaryType = 'arraybuffer';
    await new Promise<void>((resolve, reject) => {
      const cancel = () => reject(failure());
      setup.addEventListener('abort', cancel, { once: true });
      socket.onerror = socket.onclose = fail;
      socket.onmessage = ({ data }) => {
        try {
          if (data instanceof ArrayBuffer) {
            if (!started || data.byteLength % 2) throw failure();
            playback!.playPcm(new Uint8Array(data), 24000); return;
          }
          const p = JSON.parse(data);
          switch (p.event) {
            case 'ready': socket.send(JSON.stringify(start)); break;
            case 'session.started': started = true; setup.removeEventListener('abort', cancel); resolve(); break;
            case 'interrupted': playback!.interrupt(); rows.clear(); break;
            case 'transcript': {
              if (!['user', 'agent'].includes(p.role) || typeof p.text !== 'string') break;
              const row = rows.get(p.role) ?? { id: crypto.randomUUID(), text: '' };
              row.text += p.text; rows.set(p.role, row);
              events.publish({ id: row.id, role: p.role === 'user' ? 'user' : 'assistant', parts: [{ type: 'text', text: row.text }] });
              break;
            }
            case 'turn.done': rows.clear(); break;
            case 'session.ended': finish(false); break;
            case 'error': fail(); break;
          }
        } catch { fail(); }
      };
    });
    setup.throwIfAborted();
    return { stop, manualTurn() {}, toolResult() {}, continueTools() {}, comment() {},
      setMuted(value) {
        muted = value; clearTimeout(pause);
        if (value) pause = setTimeout(() => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'input_audio.end' })); }, 1000);
      },
      sendText(text) {
        if (new TextEncoder().encode(text).length > 4096) throw new GatewayError('VoiceLab text exceeds 4 KiB.');
        socket.send(JSON.stringify({ type: 'text', text }));
      } };
  } catch { fail(); signal.throwIfAborted(); throw failure(); }
}
