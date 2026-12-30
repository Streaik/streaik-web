import { GatewayError, type Gateway } from '@streaik/gateway';
import { capturePcm } from './liveTranscription';
import { getMicrophone, stopTracks } from './microphone';
import { encodeVoiceAudio, voicePlayback } from './socketVoiceAudio';
import type { VoiceCallbacks, VoiceSession } from './voiceConversation';

const pcm = { type: 'audio/pcm', rate: 16000 } as const;
// Match the official widget's explicit input/output negotiation, not a guessed server default.
export const superAgentsInit = { type: 'conversation_initiation_client_data', dynamic_variables: {},
  conversation_config_override: { asr: { user_input_audio_format: 'pcm_16000' }, tts: { agent_output_audio_format: 'pcm_16000' } } };

export async function startSuperAgentsVoice(gateway: Gateway, model: string, signal: AbortSignal, events: VoiceCallbacks): Promise<VoiceSession> {
  signal.throwIfAborted();
  const context = new AudioContext();
  const playback = voicePlayback(context, pcm);
  const lifetime = new AbortController();
  const setup = AbortSignal.any([lifetime.signal, AbortSignal.timeout(25000)]);
  const problem = () => new GatewayError('Super Agents Labs voice session failed.');
  let socket: WebSocket | undefined, stream: MediaStream | undefined, muted = false, ready = false;
  let capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  const stop = () => finish();
  const fail = () => finish(problem());
  function finish(error?: Error) {
    if (lifetime.signal.aborted) return;
    setup.removeEventListener('abort', fail);
    signal.removeEventListener('abort', stop);
    lifetime.abort(error);
    capture?.close();
    if (stream) stopTracks(stream);
    if (socket) { socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null; socket.close(); }
    playback.interrupt();
    void context.close().catch(() => {});
    if (error) events.failure(error); else events.closed();
  }
  function send(packet: object) {
    if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 128000) throw problem();
    socket.send(JSON.stringify(packet));
  }
  function publish(role: 'user' | 'assistant', text: unknown) {
    if (typeof text === 'string' && text.trim()) events.publish({ id: crypto.randomUUID(), role, parts: [{ type: 'text', text }] });
  }
  signal.addEventListener('abort', stop, { once: true });
  setup.addEventListener('abort', fail, { once: true });
  try {
    await context.resume();
    stream = await getMicrophone(setup, { channelCount: 1, echoCancellation: true, noiseSuppression: true });
    const ticket = await gateway.providerVoiceCredential(model, {}, setup);
    setup.throwIfAborted();
    if (ticket.provider !== 'superagentslabs' || Date.now() >= ticket.joinBy * 1000) throw problem();
    const ws = socket = new WebSocket(ticket.url);
    await new Promise<void>((resolve, reject) => {
      const aborted = () => reject(problem());
      setup.addEventListener('abort', aborted, { once: true });
      ws.onerror = ws.onclose = fail;
      ws.onopen = () => { try { send(superAgentsInit); } catch { fail(); } };
      ws.onmessage = ({ data }) => {
        try {
          if (typeof data !== 'string' || data.length > 4_000_000) throw problem();
          const m = JSON.parse(data);
          switch (m.type) {
            case 'error': throw problem();
            case 'ping': send({ type: 'pong', event_id: m.ping_event.event_id }); break;
            case 'conversation_initiation_metadata':
              if (!m.conversation_initiation_metadata_event?.conversation_id) throw problem();
              setup.removeEventListener('abort', aborted);
              ready = true; resolve(); break;
            case 'conversation_ended': finish(ready ? undefined : problem()); break;
            case 'interruption': playback.interrupt(); break;
            case 'audio': if (ready) playback.play(m.audio_event.audio_base_64); break;
            case 'user_transcript': publish('user', m.user_transcription_event.user_transcript); break;
            case 'agent_response': publish('assistant', m.agent_response_event.agent_response); break;
            case 'client_tool_call':
              if (m.client_tool_call.expects_response !== false) send({ type: 'client_tool_result', tool_call_id: m.client_tool_call.tool_call_id,
                result: 'Client tool not enabled', is_error: true });
              break;
          }
        } catch { fail(); }
      };
    });
    capture = await capturePcm(stream, pcm.rate, lifetime.signal, setup, bytes => {
      if (!muted && !lifetime.signal.aborted) try { send({ user_audio_chunk: encodeVoiceAudio(bytes, pcm) }); } catch { fail(); }
    }, 1600);
    setup.throwIfAborted();
    setup.removeEventListener('abort', fail);
  } catch { fail(); signal.throwIfAborted(); throw problem(); }
  return { stop, setMuted: value => { muted = value; }, interrupt: () => playback.interrupt(),
    sendText: text => send({ type: 'user_message', text }), manualTurn() {}, toolResult() {}, continueTools() {}, comment() {} };
}
