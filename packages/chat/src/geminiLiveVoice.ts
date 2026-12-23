import { geminiLiveDuplex, googleInteractionUsage, type ChatMessage, type Gateway } from '@streaik/gateway';
import type { ReasoningLevel } from './chatPreferences';
import { googleSingleSpeechConfig } from './googleSpeech';
import type { GoogleSingleSpeech } from './googleSpeech';
import { googleLiveVideo } from './googleLiveVideo';
import type { VoiceHistoryItem } from './realtimeSettings';
import type { VoiceCall, VoiceCallbacks, VoiceSession } from './voiceConversation';

type GoogleSession = Awaited<ReturnType<Awaited<ReturnType<Gateway['geminiLiveTransport']>>>>;
type Tool = { type: string; name: string; description?: string; parameters: unknown };
type Execution = { output: unknown; wire: unknown };
type Setup = { history: VoiceHistoryItem[]; instructions?: string; tools: Tool[]; speech?: GoogleSingleSpeech; reasoning?: ReasoningLevel;
  execute: (call: VoiceCall, signal: AbortSignal) => Promise<Execution> };

export function geminiLiveSetup({ history, instructions, tools, speech, reasoning }: Omit<Setup, 'execute'>) {
  const speech_config = googleSingleSpeechConfig(speech);
  const thinking_level = reasoning && reasoning !== 'none' ? reasoning : tools.length ? 'low' : undefined;
  return {
    ...(instructions ? { system_instruction: instructions } : {}),
    ...(tools.length ? { tools } : {}),
    ...(speech_config || thinking_level ? { generation_config: { ...(speech_config && { speech_config }), ...(thinking_level && { thinking_level }) } } : {}),
    ...(history.length ? { input_mode: 'silent', input: history.map(({ role, text }) => ({
      type: role === 'user' ? 'user_input' : 'model_output', content: [{ type: 'text', text }],
    })) } : {}),
  };
}

export async function startGeminiLiveVoice(gateway: Gateway, model: string, setup: Setup, signal: AbortSignal, events: VoiceCallbacks): Promise<VoiceSession> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const audio = document.createElement('audio');
  audio.autoplay = true;
  let session: GoogleSession | undefined;
  let pendingConnection: Promise<GoogleSession> | undefined;
  let stopping = false;
  let stopped = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let muted = false;
  const transcripts = new Map<string, { role: ChatMessage['role']; text: string }>();
  const finished = new Set<string>();
  const calls = new Set<string>();
  const usageRow = crypto.randomUUID();
  const usage = googleInteractionUsage();
  const tools = new Set(setup.tools.map(tool => tool.name));
  const work = new AbortController();
  const publish = (role: ChatMessage['role'], parts: ChatMessage['parts'], id = crypto.randomUUID()) => events.publish({ id, role, parts });
  const save = (id: string) => {
    const entry = transcripts.get(id);
    transcripts.delete(id);
    if (entry?.text.trim()) publish(entry.role, [{ type: 'text', text: entry.text }]);
    finished.add(id);
  };
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener('abort', stop);
    clearTimeout(timeout);
    work.abort();
    session?.transport.close();
    for (const track of stream.getTracks()) track.stop();
    audio.pause();
    audio.srcObject = null;
    for (const id of transcripts.keys()) save(id);
    const metadata = usage.metadata(model);
    if (metadata) events.publish({ id: usageRow, role: 'assistant', parts: [], metadata });
  };
  function stop() {
    if (stopped || stopping) return;
    stopping = true;
    work.abort();
    for (const track of stream.getTracks()) track.stop();
    audio.muted = true;
    if (!session) { cleanup(); return; }
    timeout = setTimeout(() => { cleanup(); events.closed(); }, 1200);
    void session.complete().catch(() => { cleanup(); events.closed(); });
  }
  const fail = () => {
    const report = !stopping && !stopped && !signal.aborted;
    cleanup();
    if (report) events.failure(new Error('The Gemini Live session disconnected.'));
    else events.closed();
  };
  const dispatch = async (id: string, name: string, input: unknown) => {
    const row = crypto.randomUUID();
    let output: unknown, result: unknown;
    let errorText: string | undefined;
    try {
      if (!tools.has(name)) throw new Error('The tool is not enabled.');
      ({ output, wire: result } = await setup.execute({ id, name, input }, work.signal));
    } catch {
      errorText = 'The tool could not complete.';
      result = { error: errorText };
    }
    if (work.signal.aborted) return;
    if (tools.has(name)) publish('assistant', [{ type: 'dynamic-tool', toolCallId: id, toolName: name, input,
      ...(errorText ? { state: 'output-error', errorText } as const : { state: 'output-available', output } as const) }], row);
    const active = session ?? await pendingConnection;
    if (!work.signal.aborted) await active?.send({ event_type: 'function_result', call_id: id, name, is_error: !!errorText, result: result ?? null });
  };
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', stop, { once: true });
    const connect = await gateway.geminiLiveTransport(model, geminiLiveSetup(setup), stream, audio, signal);
    session = await connect();
    void (async () => {
      while (session && !stopped) {
        let reconnect = false;
        for await (const event of session.receive()) {
          usage.observe(event);
          if (event.event_type === 'interaction.requires_reconnection' && !stopping) {
            session.detach();
            session = undefined;
            pendingConnection = connect();
            reconnect = true;
            break;
          }
          if (event.event_type === 'error' || event.event_type === 'interaction.status_update' && event.status === 'failed') throw new Error();
          if (event.event_type === 'interaction.completed' || event.event_type === 'interaction.cancelled') break;
          if (!stopping && event.event_type === 'function_call' && typeof event.call_id === 'string' &&
              typeof event.name === 'string' && !calls.has(event.call_id)) {
            calls.add(event.call_id);
            void dispatch(event.call_id, event.name, event.arguments ?? {}).catch(fail);
          }
          if (!('transcript_id' in event) || typeof event.transcript_id !== 'string' || finished.has(event.transcript_id)) continue;
          const id = event.transcript_id;
          if (event.event_type === 'output.transcript.start') {
            if (!transcripts.has(id)) transcripts.set(id, { role: event.source === 'user' ? 'user' : 'assistant', text: '' });
          } else if (event.event_type === 'output.transcript.delta' && event.transcription_type !== 'interim' && typeof event.text === 'string') {
            const entry = transcripts.get(id);
            if (entry) entry.text = (entry.text + event.text).slice(0, 32000);
          } else if (event.event_type === 'output.transcript.stop') save(id);
        }
        if (!reconnect) break;
        session = await pendingConnection;
        pendingConnection = undefined;
        if (!session || stopped || stopping || signal.aborted) { session?.transport.close(); break; }
        session.transport.setAudioEnabled(!muted);
      }
      cleanup(); events.closed();
    })().catch(fail);
    const sendVideo = googleLiveVideo(data => {
      void session?.send({ event_type: 'input.video.append', mime_type: 'image/jpeg', data }).catch(fail);
    }, () => !stopping && !stopped && session?.transport.dataChannel?.readyState === 'open' &&
      ((session.transport.dataChannel as RTCDataChannel).bufferedAmount ?? 0) < 64_000, 60_000);
    return {
      setMuted(value) {
        muted = value;
        for (const track of stream.getAudioTracks()) track.enabled = !value;
        session?.transport.setAudioEnabled(!value);
      },
      sendText: model === geminiLiveDuplex ? undefined : text => {
        const active = session;
        if (!active || stopping || stopped) return;
        void active.send(text).then(() => { if (!stopped) publish('user', [{ type: 'text', text }]); }, fail);
      },
      sendVideo,
      stop, manualTurn() {}, toolResult() {}, continueTools() {}, comment() {},
    };
  } catch (error) { cleanup(); throw error; }
}
