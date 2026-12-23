import { mergeRealtimeUsage, realtimeUsageMetadata, usageSnapshot, type ChatMessage, type TokenRates } from '@streaik/gateway';
import type { SocketVoiceSetup } from './socketVoiceSettings';
import type { VoiceCall, VoiceCallbacks } from './voiceConversation';

type Wire = Record<string, unknown>;
const obj = (v: unknown): Wire => v && typeof v === 'object' && !Array.isArray(v) ? v as Wire : {};
const text = (v: unknown) => typeof v === 'string' ? v : undefined;
const list = (v: unknown) => Array.isArray(v) ? v : [];
const row = (role: 'user' | 'assistant'): ChatMessage => ({ id: crypto.randomUUID(), role, parts: [] });

type IO = { send: (event: Wire) => void; play: (audio: string, mimeType?: string) => void; interrupt: () => void; ready: () => void };

export function createSocketVoiceProtocol(setup: SocketVoiceSetup, events: VoiceCallbacks, io: IO, rates?: TokenRates) {
  const google = setup.provider === 'google';
  let user: ChatMessage | undefined, assistant: ChatMessage | undefined;
  let billedReply: ChatMessage | undefined, googleUsage: Wire | undefined;
  let lastTurnUsage: Wire | undefined;
  let betweenTurns = false, unassigned: ChatMessage | undefined;
  let unassignedUsage: Wire | undefined;
  let batch: { messageId: string; calls: VoiceCall[]; outputs: Map<string, unknown> } | undefined;
  let active = false, stopping = false, prompted = false, hearing = false, bytesSent = 0;
  let responseId: string | undefined, interrupted = false;
  let spacexsiCalls: unknown[] = [];
  const seenCalls = new Set<string>();
  const userItems = new Map<string, ChatMessage>();
  const eventIds = new Set<string>();
  const recent = (map: Map<string, ChatMessage>, id: string, role: 'user' | 'assistant') => {
    let message = map.get(id);
    if (!message) {
      if (map.size >= 256) map.delete(map.keys().next().value!);
      message = row(role); map.set(id, message);
    }
    return message;
  };
  function transcript(message: ChatMessage, value: string, append: boolean) {
    const part = message.parts[0];
    const next = `${append && part?.type === 'text' ? part.text : ''}${value}`.slice(0, 32000);
    if (!next.trim() || (part?.type === 'text' && part.text === next)) return;
    message.parts = [{ type: 'text', text: next }];
    events.publish({ ...message });
  }
  function result(id: string, name: string, value: unknown) {
    return { id, name, response: value && typeof value === 'object' && !Array.isArray(value) ? value : { result: value ?? null } };
  }
  function spacexsiOutput(id: string, value: unknown) {
    io.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output: JSON.stringify(value ?? null) } });
  }
  function tools(items: unknown[]) {
    if (stopping) return;
    const calls: VoiceCall[] = [], rejected: ReturnType<typeof result>[] = [];
    for (const raw of items) {
      const call = obj(raw), id = text(google ? call.id : call.call_id), name = text(call.name);
      if (!id || id.length > 256 || !name || name.length > 64 || (!google && call.type !== 'function_call') || seenCalls.has(id)) continue;
      if (seenCalls.size >= 150) throw new Error('The voice session reached its tool call limit.');
      seenCalls.add(id);
      try {
        if (batch || !setup.toolNames.has(name)) throw new Error();
        const args = google ? call.args ?? {} : JSON.parse(text(call.arguments) ?? '{}') as unknown;
        calls.push({ id, name, input: args });
      } catch {
        const error = { error: 'Tool unavailable or arguments invalid.' };
        if (google) rejected.push(result(id, name, error)); else spacexsiOutput(id, error);
      }
    }
    if (rejected.length) io.send({ toolResponse: { functionResponses: rejected } });
    if (calls.length) {
      const message = assistant ?? row('assistant');
      if (google) billedReply ??= message;
      assistant = undefined;
      batch = { messageId: message.id, calls, outputs: new Map() };
      events.tools({ ...message }, calls);
    } else if (!google && !batch && items.some(raw => obj(raw).type === 'function_call')) io.send({ type: 'response.create' });
  }
  function ready() {
    if (active) return;
    if (google && setup.history.length) io.send({ clientContent: { turns: setup.history.map(({ role, text }) => ({
      role: role === 'user' ? 'user' : 'model', parts: [{ text }],
    })), turnComplete: setup.initialHistory === true } });
    if (!google) for (const { role, text } of setup.history) io.send({ type: 'conversation.item.create', item: {
      type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
    } });
    active = true;
    io.ready();
  }
  function gemini(event: Wire) {
    if (event.setupComplete != null) ready();
    if (event.error) throw new Error('Gemini Live rejected a voice session event. Check the selected model and settings.');
    const content = obj(event.serverContent);
    if (content.inputTranscription || content.outputTranscription || content.modelTurn || content.generationComplete || content.interrupted || event.toolCall) {
      betweenTurns = false;
      unassigned = undefined;
      unassignedUsage = undefined;
    }
    const usage = usageSnapshot(event.usageMetadata);
    if (usage) {
      if (!betweenTurns) googleUsage = mergeRealtimeUsage(googleUsage, usage);
      else if (!lastTurnUsage || Object.entries(usage).some(([key, value]) => JSON.stringify(value) !== JSON.stringify(lastTurnUsage?.[key]))) {
        // A repeated completion does not start a turn. Keep any new counters without charging either turn.
        const reply = unassigned ??= row('assistant');
        unassignedUsage = mergeRealtimeUsage(unassignedUsage, usage);
        const { providerMetadata } = realtimeUsageMetadata('google', unassignedUsage, { shape: 'google-live', scope: 'turn', confirmed: false });
        events.publish({ ...reply, metadata: { providerMetadata } });
      }
    }
    if (content.interrupted === true) { io.interrupt(); billedReply ??= assistant; assistant = undefined; }
    const input = text(obj(content.inputTranscription).text);
    if (input) transcript(user ??= row('user'), input, true);
    const output = text(obj(content.outputTranscription).text);
    if (output && !content.interrupted) transcript(assistant ??= row('assistant'), output, true);
    for (const raw of list(obj(content.modelTurn).parts)) {
      const part = obj(raw), inline = obj(part.inlineData), mime = text(inline.mimeType), data = text(inline.data);
      if (!setup.textOnly && mime?.startsWith('audio/pcm') && data && !stopping && !content.interrupted) io.play(data, mime);
      if (!content.interrupted && !output && part.thought !== true && typeof part.text === 'string') transcript(assistant ??= row('assistant'), part.text, true);
    }
    tools(list(obj(event.toolCall).functionCalls));
    const cancelled = list(obj(event.toolCallCancellation).ids);
    if (batch && batch.calls.some(call => cancelled.includes(call.id))) {
      const current = batch;
      batch = undefined;
      const remaining = current.calls.filter(call => !cancelled.includes(call.id));
      if (remaining.length && !stopping) io.send({ toolResponse: { functionResponses: remaining.map(({ id, name }) =>
        result(id, name, { error: 'The tool batch was interrupted.' })) } });
      events.cancelTools?.(current.messageId);
    }
    if (content.turnComplete === true) {
      if (googleUsage) {
        const reply = assistant ?? billedReply ?? row('assistant');
        reply.metadata = realtimeUsageMetadata('google', googleUsage, { shape: 'google-live', scope: 'turn', rates });
        events.publish({ ...reply, parts: [] }); // Metadata-only upsert; retain already published tools and transcript.
        lastTurnUsage = googleUsage;
      }
      googleUsage = billedReply = undefined;
      user = assistant = undefined;
      betweenTurns = true;
      prompted = false;
      if (stopping) events.closed();
    }
    if (event.goAway != null) events.closed();
  }
  function flushUsage() {
    if (!googleUsage) return;
    const reply = assistant ?? billedReply ?? row('assistant');
    // Without a completed generation boundary, retain the native sample but do not book it as another turn.
    const { providerMetadata } = realtimeUsageMetadata('google', googleUsage, { shape: 'google-live', scope: 'turn', confirmed: false });
    googleUsage = undefined;
    events.publish({ ...reply, metadata: { providerMetadata }, parts: [] });
  }
  function spacexsi(event: Wire) {
    const type = event.type, id = text(event.event_id), itemId = text(event.item_id);
    if (id) {
      if (eventIds.has(id)) return;
      if (eventIds.size >= 2048) eventIds.delete(eventIds.values().next().value!);
      eventIds.add(id);
    }
    if (type === 'session.updated') ready();
    else if (type === 'error') {
      const code = obj(event.error).code;
      if (code === 'input_audio_buffer_commit_empty') { prompted = false; return; }
      if (code === 'response_cancel_not_active' || code === 'conversation_already_has_active_response') return;
      throw new Error('SpaceXSI rejected a voice session event. Check the selected model and settings.');
    } else if (type === 'input_audio_buffer.speech_started') {
      io.interrupt();
      interrupted = !!responseId;
      if (itemId) events.publish({ ...recent(userItems, itemId, 'user') });
    } else if (type === 'input_audio_buffer.committed') {
      if (itemId) {
        const message = recent(userItems, itemId, 'user');
        if (!message.parts.length) events.publish({ ...message });
      }
      if (setup.manual && prompted && !stopping) io.send({ type: 'response.create' });
    } else if (itemId && (type === 'conversation.item.input_audio_transcription.completed' || type === 'conversation.item.input_audio_transcription.updated')) {
      transcript(recent(userItems, itemId, 'user'), text(event.transcript) ?? '', false);
    } else if (type === 'response.created') {
      responseId = text(obj(event.response).id);
      assistant = undefined;
      interrupted = false;
      spacexsiCalls = [];
    } else if (type === 'response.output_audio.delta' || type === 'response.audio.delta') {
      const delta = text(event.delta);
      if (!stopping && !interrupted && delta) io.play(delta);
    } else if (typeof type === 'string' && /^response\.(?:output_)?(?:audio_transcript|text)\.(?:delta|done)$/.test(type)) {
      const delta = type.endsWith('.delta'), content = text(delta ? event.delta : event.transcript ?? event.text);
      if (!interrupted && content) transcript(assistant ??= row('assistant'), content, delta);
    } else if (type === 'response.function_call_arguments.done' || type === 'response.output_item.done') {
      const call = type === 'response.output_item.done' ? obj(event.item) : { ...event, type: 'function_call' };
      if (call.type === 'function_call' && spacexsiCalls.length < 150) spacexsiCalls.push(call);
    } else if (type === 'response.done') {
      const response = obj(event.response);
      if (response.status === 'failed') throw new Error('The Grok Voice response failed.');
      if (!interrupted && (response.status === 'completed' || response.status === undefined)) tools([...list(response.output), ...spacexsiCalls]);
      assistant = undefined; responseId = undefined; spacexsiCalls = []; prompted = false;
      if (stopping) events.closed();
    }
  }
  return {
    flushUsage,
    open() { io.send(google ? { setup: setup.session } : { type: 'session.update', session: setup.session }); },
    receive(raw: unknown) { if (google) gemini(obj(raw)); else spacexsi(obj(raw)); },
    sendText(value: string) {
      if (!google || !active || stopping || batch || prompted || !value.trim() || value.length > 16_000)
        throw new Error('Wait for the current Live turn to finish before sending another message.');
      io.send(setup.textOnly ? { clientContent: { turns: [{ role: 'user', parts: [{ text: value }] }], turnComplete: true } }
        : { realtimeInput: { text: value } });
      transcript(row('user'), value, false);
      prompted = true;
    },
    video(data: string) {
      if (google && active && !stopping) io.send({ realtimeInput: { video: { data, mimeType: 'image/jpeg' } } });
    },
    endAudio() {
      if (!google || !active || !bytesSent) return;
      if (setup.manual && hearing) io.send({ realtimeInput: { activityEnd: {} } });
      else if (!setup.manual) io.send({ realtimeInput: { audioStreamEnd: true } });
      hearing = false;
      bytesSent = 0;
    },
    audio(data: string, byteLength: number) {
      if (!active || stopping || batch || (setup.manual && prompted)) return;
      if (google) {
        if (setup.manual && !hearing) { io.send({ realtimeInput: { activityStart: {} } }); hearing = true; }
        io.send({ realtimeInput: { audio: { data, mimeType: 'audio/pcm;rate=16000' } } });
      } else io.send({ type: 'input_audio_buffer.append', audio: data });
      bytesSent += byteLength;
    },
    manualTurn() {
      if (!active || stopping || batch || !setup.manual || prompted || (google ? !hearing : bytesSent < (setup.input.type === 'audio/pcm' ? setup.input.rate / 5 : 1600))) return;
      prompted = true; hearing = false; bytesSent = 0;
      io.send(google ? { realtimeInput: { activityEnd: {} } } : { type: 'input_audio_buffer.commit' });
    },
    toolResult(id: string, value: unknown) {
      if (!stopping && batch?.calls.some(call => call.id === id) && !batch.outputs.has(id)) batch.outputs.set(id, value);
    },
    continueTools(_choice?: string, end?: boolean) {
      if (!batch || stopping || batch.outputs.size !== batch.calls.length) return;
      const { calls, outputs } = batch;
      batch = undefined;
      if (google) io.send({ toolResponse: { functionResponses: calls.map(({ id, name }) => result(id, name, outputs.get(id))) } });
      else {
        for (const { id } of calls) spacexsiOutput(id, outputs.get(id));
        if (!end) io.send({ type: 'response.create' });
      }
    },
    stop() {
      stopping = true;
      io.interrupt();
      if (batch) events.cancelTools?.(batch.messageId);
      if (google && active && !batch) {
        const drain = !!bytesSent && (!setup.manual || hearing) || prompted;
        this.endAudio();
        return drain;
      }
      return !google && active && !batch && (!!responseId || prompted);
    },
  };
}
