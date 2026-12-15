import { GatewayError, type ChatMessage, type Gateway } from '@streaik/gateway';
import Ajv from 'ajv';
import Ajv2019 from 'ajv/dist/2019.js';
import Ajv2020 from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import { capturePcm } from './liveTranscription';
import { getMicrophone, stopTracks } from './microphone';
import { omnioPlayback } from './omnioPlayback';
import type { VoiceCallbacks, VoiceCall, VoiceSession } from './voiceConversation';

type Packet = Record<string, unknown>;
type Tool = { name: string; description?: string; parameters: object };
type Options = {
  native?: object;
  instructions?: string;
  messages: readonly ChatMessage[];
  tools: readonly Tool[];
  maxCalls?: number;
  stopTools?: readonly string[];
  execute(call: VoiceCall, signal: AbortSignal): Promise<{ output: unknown; wire: unknown }>;
  preview(text: string): void;
  notice(text: string): void;
};
const record = (value: unknown): Packet | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Packet : undefined;
const string = (value: unknown) => typeof value === 'string' ? value : '';
const encode = (value: unknown) => JSON.stringify(value) ?? 'null';
const bytes = new TextEncoder();
const toolName = (name: string) => /^[\w.-]{1,64}$/.test(name) && !/^snx_/i.test(name);

export function omnioHistory(messages: readonly ChatMessage[]) {
  const history: Packet[] = [], seen = new Set<string>();
  let budget = 45_000;
  function add(...items: Packet[]) {
    const size = JSON.stringify(items).length;
    if (size > budget || history.length + items.length > 500) return false;
    budget -= size;
    history.unshift(...items);
    return true;
  }
  for (const message of messages.slice(-500).reverse()) {
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    for (const part of [...message.parts].reverse()) {
      if (part.type === 'text' && part.text.trim()) {
        if (!add(message.role === 'user' ? { type: 'user_input', text: part.text.slice(-4000), typed: message.metadata?.omnioTyped !== false }
          : { type: 'agent_output', text: part.text.slice(-4000) })) return history;
      } else if (message.role === 'assistant' && 'toolCallId' in part && (part.state === 'output-available' || part.state === 'output-error')) {
        const name = part.type === 'dynamic-tool' ? part.toolName : part.type.slice(5);
        const id = part.toolCallId;
        if (!toolName(name) || seen.has(id)) continue;
        const args = encode(part.input ?? {}), output = part.state === 'output-available' ? encode(part.output) : part.errorText;
        if (args.length + output.length > 12_000) continue;
        seen.add(id);
        if (!add({ type: 'tool_call', name, call_id: id, arguments: args }, { type: 'tool_result', call_id: id, output,
          status: part.state === 'output-error' ? 'error' : 'ok' })) return history;
      }
    }
  }
  return history;
}

function setup(options: Options) {
  // App-owned audio, history, and function declarations cannot be overridden by native settings.
  const native = record(options.native) ?? {};
  const instructions = [options.instructions, string(native.instructions)].filter(Boolean).join('\n\n').slice(0, 8000);
  const tools: Packet[] = Array.isArray(native.tools) ? native.tools.flatMap((item: unknown) => {
    const tool = record(item);
    return tool?.type === 'mcp' || tool?.type === 'webhook' ? [tool] : [];
  }).slice(0, 64) : [];
  const schemaOptions = { strict: false, validateFormats: false, ownProperties: true, addUsedSchema: false } as const;
  const validators = [new Ajv(schemaOptions), new Ajv2019(schemaOptions), new Ajv2020(schemaOptions)];
  const allowed = new Map<string, ValidateFunction>();
  let budget = 30_000 - instructions.length - JSON.stringify(tools).length;
  for (const { name, description, parameters } of options.tools) {
    if (!toolName(name) || allowed.has(name) || !record(parameters) || JSON.stringify(parameters).length > 12_000 ||
      tools.some(tool => tool.name === name || tool.type === 'mcp' && name.startsWith(`${string(tool.server_label)}_`))) continue;
    const tool = { type: 'function', name, description: (description ?? name).slice(0, 1024), parameters };
    const cost = JSON.stringify(tool).length + 1;
    if (tools.length >= 64 || cost > budget) continue;
    budget -= cost;
    const dialect = string(record(parameters)?.$schema);
    try {
      const validator = validators[dialect.includes('2020-12') ? 2 : dialect.includes('2019-09') ? 1 : 0];
      allowed.set(name, validator.compile(parameters));
      tools.push(tool);
    } catch { /* Omit tools whose argument schema cannot be validated locally. */ }
  }
  const history = omnioHistory(options.messages);
  return { allowed, payload: { ...native, instructions: instructions || undefined, tools, history, typing_enabled: true,
    input_audio_format: 'pcm_s16le', input_num_channels: 1, input_sample_rate: 16000,
    output_audio_format: 'pcm_s16le', output_sample_rate: 24000 } };
}

export async function startOmnioVoice(gateway: Gateway, options: Options, signal: AbortSignal, events: VoiceCallbacks): Promise<VoiceSession> {
  signal.throwIfAborted();
  const { payload, allowed } = setup(options);
  const context = new AudioContext();
  const resumed = context.resume(); void resumed.catch(() => {});
  const lifetime = new AbortController(), running = lifetime.signal;
  const startup = AbortSignal.any([running, AbortSignal.timeout(30_000)]);
  type Speech = { id: string; text: string; cancelled: boolean };
  type Call = { row: string; name: string; input: unknown; controller?: AbortController; dispatched?: boolean; executed?: boolean; output?: unknown; sent?: string };
  const speech = new Map<number, Speech>(), committed = new Map<number, string>(), calls = new Map<string, Call>(), completedCalls = new Set<string>();
  let stream: MediaStream | undefined, socket: WebSocket | undefined, capture: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let playback: ReturnType<typeof omnioPlayback> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  let ready = false, stopping = false, stopSent = false, lastOutput = -1, callCount = 0, toolsStopped = false, fatal: Error | undefined;
  const failure = () => new GatewayError('The Soniox Omnio voice session disconnected or could not start.');
  const stopped = () => finish();

  function publishSpeech(id: string, text: string, draft = false) {
    events.publish({ id, role: 'assistant', parts: text.trim() ? [{ type: 'text', text }] : [], metadata: { omnioProvisional: draft } });
  }

  function toolRow(id: string, call: Call, status?: string, output?: unknown) {
    const base = { type: 'dynamic-tool' as const, toolName: call.name, toolCallId: id, input: call.input,
      ...(!call.executed && { providerExecuted: true }) };
    events.publish({ id: call.row, role: 'assistant', metadata: { omnioProvisional: status === undefined }, parts: [status === undefined ? { ...base, state: 'input-available' }
      : status === 'ok' ? { ...base, state: 'output-available', output }
        : { ...base, state: 'output-error', errorText: string(output) || 'The tool call was cancelled.' }] });
  }

  function finish(error?: Error) {
    if (running.aborted) return;
    lifetime.abort(error);
    clearTimeout(timer);
    signal.removeEventListener('abort', stopped);
    capture?.close(); if (stream) stopTracks(stream);
    if (socket) { socket.onmessage = socket.onerror = socket.onclose = null; socket.close(); }
    playback?.close(); void context.close().catch(() => {});
    options.preview('');
    for (const output of speech.values()) publishSpeech(output.id, '');
    for (const [id, call] of calls) {
      call.controller?.abort();
      toolRow(id, call, 'cancelled', call.executed ? 'The tool may have run, but Omnio did not confirm the result.' : undefined);
    }
    if (error) events.failure(error); else events.closed();
  }

  function send(frame: Packet | ArrayBuffer) {
    if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 256_000) throw failure();
    if (frame instanceof ArrayBuffer) socket.send(frame); else socket.send(encode(frame));
  }

  function sendResult(id: string, call: Call, result?: string, error?: string) {
    if (!calls.has(id) || stopping || running.aborted) return;
    if (result !== undefined && bytes.encode(result).length > 65_536) { result = undefined; error = 'The tool result exceeded Omnio’s size limit.'; }
    call.sent = result ?? error;
    send({ type: 'tool_result', call_id: id, result, error });
  }

  function trackTool(event: Packet) {
    const id = string(event.call_id), name = string(event.name);
    const args = string(event.arguments);
    if (!id || id.length > 256 || !name || name.length > 256 || completedCalls.has(id)) return;
    let input: unknown;
    try { if (args.length <= 64_000) input = JSON.parse(args); } catch { /* Reply with an error on tool_call. */ }
    let call = calls.get(id);
    if (!call) {
      if (calls.size >= 64 || completedCalls.size >= 4096) throw failure();
      call = { row: crypto.randomUUID(), name, input };
      calls.set(id, call);
      toolRow(id, call);
    }
    if (event.type !== 'tool_call' || call.dispatched || stopping) return;
    call.dispatched = true;
    const validate = allowed.get(name);
    if (!validate || name !== call.name || toolsStopped || callCount >= (options.maxCalls ?? Infinity)) {
      sendResult(id, call, undefined, 'This tool is not available for the voice session.'); return;
    }
    if (!record(input) || !validate(input)) { sendResult(id, call, undefined, 'Tool arguments do not match the configured schema.'); return; }
    call.input = input;
    call.executed = true;
    callCount++;
    if (options.stopTools?.includes(name)) toolsStopped = true;
    const controller = call.controller = new AbortController();
    const target = call;
    void options.execute({ id, name, input }, controller.signal).then(({ output, wire }) => {
      if (controller.signal.aborted) return;
      target.output = output;
      const result = record(wire);
      if (result?.isError === true || result?.is_error === true) sendResult(id, target, undefined, (string(result.error) || encode(wire)).slice(0, 8000));
      else sendResult(id, target, typeof wire === 'string' ? wire : encode(wire));
    }, () => {
      if (!controller.signal.aborted) sendResult(id, target, undefined, 'The client could not complete this tool call.');
    }).catch(() => finish(failure()));
  }

  function report(index: number, played_s: number, done: boolean) {
    try {
      send({ type: 'position', output_index: index, played_s, done });
      const output = speech.get(index);
      if (done && output && !output.cancelled && !stopping) {
        publishSpeech(output.id, output.text);
        speech.delete(index); committed.set(index, output.id);
        if (committed.size > 4096) committed.delete(committed.keys().next().value!);
      }
      if (stopping && playback?.idle) sendStop();
    } catch { finish(failure()); }
  }

  function sendStop() {
    if (stopSent || running.aborted) return;
    stopSent = true;
    send({ type: 'stop' });
  }

  function handle(event: Packet) {
    const { type, output_index: index } = event;
    if (type === 'error') { fatal = failure(); if (!ready) finish(fatal); return; }
    if (type === 'interaction_ended') {
      const normal = stopping || event.reason === 'max_duration' || event.reason === 'context_limit_exceeded';
      finish(fatal ?? (normal ? undefined : failure())); return;
    }
    if (type === 'user_hearing') options.preview(`${string(event.final)}${string(event.nonfinal)}`.slice(0, 4000));
    if (type === 'user_input') {
      options.preview('');
      const text = string(event.text).slice(0, 32_000);
      if (text.trim()) events.publish({ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }], metadata: { omnioTyped: event.typed === true } });
    }
    if (type === 'user_text_rejected') options.notice('Omnio did not accept the typed message. Try a shorter message or send it again shortly.');
    if (type === 'tool_start' || type === 'tool_call') trackTool(event);
    if (type === 'tool_cancel' || type === 'tool_result') {
      const id = string(event.call_id), call = calls.get(id);
      if (!call) return;
      call.controller?.abort();
      call.dispatched = true;
      if (type === 'tool_cancel') { toolRow(id, call, 'cancelled'); return; }
      calls.delete(id); completedCalls.add(id);
      const output = string(event.output), status = string(event.status);
      let value: unknown = output;
      if (status === 'ok') {
        if (call.sent === output && call.output !== undefined) value = call.output;
        else try { value = JSON.parse(output); } catch { /* Plain text tool result. */ }
      }
      toolRow(id, call, status, value);
    }
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) return;
    if (type === 'agent_output_start' && index > lastOutput && !stopping) {
      if (speech.size >= 128) throw failure();
      lastOutput = index;
      speech.set(index, { id: crypto.randomUUID(), text: '', cancelled: false });
      playback?.start(index);
    }
    const output = speech.get(index);
    if (type === 'agent_output_heard') {
      const row = output?.id ?? committed.get(index);
      if (row) publishSpeech(row, string(event.text).slice(0, 32_000));
      speech.delete(index); committed.delete(index);
    } else if (!output) return;
    else if (type === 'agent_output_cancel') {
      output.cancelled = true; playback?.cancel(index);
    } else if (type === 'agent_output_end') playback?.end(index);
    else if (!output.cancelled && !stopping && (type === 'agent_output_text' || type === 'agent_output_text_end')) {
      output.text = `${type === 'agent_output_text' ? output.text : ''}${string(event.text)}`.slice(0, 32_000);
      publishSpeech(output.id, output.text, true);
    } else if (type === 'agent_output_audio') playback?.audio(index, string(event.audio));
  }

  signal.addEventListener('abort', stopped, { once: true });
  try {
    stream = await getMicrophone(startup);
    await resumed;
    const credential = await gateway.omnioCredential(payload, startup);
    startup.throwIfAborted();
    const target = socket = new WebSocket(credential.url, credential.protocols);
    let inputRate = 16000;
    await new Promise<void>((resolve, reject) => {
      const cancel = () => { startup.removeEventListener('abort', cancel); reject(startup.reason); };
      startup.addEventListener('abort', cancel, { once: true });
      target.onerror = () => finish(fatal ?? failure());
      target.onclose = () => finish(fatal ?? (stopping ? undefined : failure()));
      target.onmessage = ({ data }) => {
        try {
          if (typeof data !== 'string' || data.length > 1_000_000) throw failure();
          const event = record(JSON.parse(data));
          if (!event) throw failure();
          if (ready || event.type === 'error') { handle(event); return; }
          if (event.type !== 'interaction_ready' || string(event.interaction_id).toLowerCase() !== credential.interactionId ||
            event.input_format !== 'pcm_s16le' || event.output_format !== 'pcm_s16le' || event.input_num_channels !== 1 ||
            typeof event.input_sample_rate !== 'number' || ![8000, 16000, 24000, 44100, 48000].includes(event.input_sample_rate) ||
            typeof event.output_sample_rate !== 'number' || ![8000, 16000, 24000, 44100, 48000].includes(event.output_sample_rate)) throw failure();
          inputRate = event.input_sample_rate;
          playback = omnioPlayback(context, event.output_sample_rate, report);
          ready = true;
          startup.removeEventListener('abort', cancel); resolve();
        } catch { finish(failure()); }
      };
      if (startup.aborted) cancel();
    });
    capture = await capturePcm(stream, inputRate, running, startup, audio => {
      if (stopping || running.aborted) return;
      try { if (audio.byteLength) send(audio); } catch { finish(failure()); }
    });
    startup.throwIfAborted();
    return {
      manualTurn() {}, comment() {}, toolResult() {}, continueTools() {},
      setMuted(muted) { stream?.getAudioTracks().forEach(track => { track.enabled = !muted; }); },
      sendText(text) { if (!stopping && !running.aborted && text.trim()) send({ type: 'user_text', text }); },
      interrupt() { if (!stopping && !running.aborted) send({ type: 'stop_agent_output' }); },
      stop() {
        if (stopping || running.aborted) return;
        stopping = true;
        capture?.close(); if (stream) stopTracks(stream);
        for (const call of calls.values()) call.controller?.abort();
        try {
          playback?.stop();
          if (playback?.idle) sendStop();
          timer = setTimeout(() => finish(fatal), 2000);
        } catch { finish(failure()); }
      },
    };
  } catch (error) {
    const problem = signal.aborted ? undefined : fatal ?? (error instanceof GatewayError || error instanceof DOMException && error.name !== 'AbortError' ? error : failure());
    finish(problem);
    throw problem ?? signal.reason;
  }
}
