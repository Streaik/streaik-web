import { GatewayError, expectEventStream } from './index.ts';
import { addisScribeModel, addisScribeSocket, addisTicket } from './addis.ts';
import type { AddisScribeLanguage, AddisScribeSession } from './addis.ts';
import { giggySttSocket, validGiggyToken } from './giggy.ts';

export const gatewayTranscriptionEndpoints = ['/api/transcriptions', '/v1/audio/transcriptions', '/api/transcriptions/stream'] as const;
export type GatewayTranscriptionEndpoint = typeof gatewayTranscriptionEndpoints[number];
export const isTranscriptionEndpoint = (value: unknown): value is GatewayTranscriptionEndpoint =>
  gatewayTranscriptionEndpoints.some(endpoint => endpoint === value);

import { mediaResponseDetails } from './mediaResponse.ts';

export type TranscriptSegment = { text: string; startSecond: number; endSecond: number; speaker?: string };
export type Transcript = { text: string; segments: TranscriptSegment[]; durationInSeconds?: number; language?: string;
  words?: readonly unknown[];
  usage?: Record<string, unknown>;
  providerMetadata?: { gateway?: { cost: number }; google?: Record<string, unknown>; openai?: Record<string, unknown>; addisai?: Record<string, unknown>;
    aquavoice?: Record<string, unknown>; reson8?: Record<string, unknown>; returnzero?: Record<string, unknown>;
    plotweaver?: Record<string, unknown>; aircapsai?: Record<string, unknown>; giggy?: Record<string, unknown>; modulate?: Record<string, unknown>; shihab?: Record<string, unknown>;
    'vatistech'?: Record<string, unknown>; meetwave?: Record<string, unknown>; voicelab?: Record<string, unknown>; duudlaga?: Record<string, unknown>; fourhz?: Record<string, unknown>;
    kittenml?: Record<string, unknown>; morph?: { turns: { item_id: string; usage: Record<string, unknown> }[] } };
  transcriptionResponse?: Record<string, unknown>;
  sourceResponses?: { offset: number; end: number; result: Record<string, unknown> }[];
  /** Provider-reported session counters observed in the browser, not gateway billing. */
  realtimeUsage?: { source: 'browser'; finalAudioMs?: number; totalAudioMs?: number; billedAudioMs?: number } };
type TranscriptionValue = string | number | boolean | null | TranscriptionConfig | readonly TranscriptionValue[];
export type TranscriptionConfig = { [key: string]: TranscriptionValue | undefined };
export const transcriptionTimestampGranularities = ['word', 'segment'] as const;
export type TranscriptionTimestampGranularity = typeof transcriptionTimestampGranularities[number];
export type TranscriptionOptions = { providerOptions?: Readonly<Record<string, TranscriptionConfig>>; language?: string; prompt?: string;
  diarization?: boolean; timestampGranularities?: readonly TranscriptionTimestampGranularity[] };
export type GoogleLiveTranscriptionConfig = { languageCodes?: string[]; customVocabulary?: string[]; mode?: 'VERBATIM' | 'SMART'; sourceText?: string };
export type LiveTranscriptionOptions = { language?: string; google?: GoogleLiveTranscriptionConfig; speechmatics?: { region?: string }; chatTurns?: boolean; native?: TranscriptionConfig; catalogRealtime?: boolean };
export type NativeSocketTranscriptionProvider = 'aquavoice' | 'elevenlabs' | 'soniox' | 'mistral' | 'deepl' | 'palabraai' | 'fishaudio' | 'voicemaker' | 'aircapsai' | 'vatistech' | 'plotweaver' | 'reson8';
export type NativeSocketTranscriptionCredential = { provider: NativeSocketTranscriptionProvider; url: string; secret: string };
export type BinaryNativeTranscriptionCredential = { provider: 'speechmatics' | 'smallestai' | 'cartesia'; url: string; secret: string };
export type BreadTranscriptionCredential = { provider: 'breadtts'; url: string; secret: string };
export type TogetherTranscriptionCredential = { provider: 'together'; model: string; secret: string };
export type LiveTranscriptionCredential = { provider: 'openai'; secret: string }
  | { provider: 'kittenml'; secret: string }
  | { provider: 'meetwave'; url: string; secret: string }
  | { provider: 'duudlaga' | 'voicelab'; url: string; secret: string }
  | { provider: 'sado'; config: RTCConfiguration }
  | { provider: 'ticketed-binary'; url: string }
  | { provider: 'morph'; secret: string; url: string }
  | { provider: 'speechall'; secret: string; url: string }
  | { provider: 'addisai'; session: AddisScribeSession; speakers: boolean }
  | { provider: 'fourhz'; url: string }
  | { provider: 'gladia' | 'google' | 'assemblyai'; url: string }
  | { provider: 'deepgram' | 'giggy' | 'shihab'; url: string; secret: string }
  | NativeSocketTranscriptionCredential | BinaryNativeTranscriptionCredential | TogetherTranscriptionCredential | BreadTranscriptionCredential;

const mediaTypes: Record<string, string> = {
  mp3: 'audio/mpeg', mpga: 'audio/mpeg', mpeg: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'audio/mp4',
  webm: 'audio/webm', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', aac: 'audio/aac',
  aif: 'audio/aiff', aiff: 'audio/aiff', wma: 'audio/x-ms-wma', mov: 'audio/quicktime',
};
export const transcriptionFileAccept = `audio/*,${Object.keys(mediaTypes).map(ext => `.${ext}`).join(',')}`;
export function transcriptionUploadLimit(route: GatewayTranscriptionEndpoint) {
  if (route === '/v1/audio/transcriptions') return 25 * 1024 * 1024 - 16 * 1024;
  // JSON carries base64; leave room for settings under Kestrel's default 30 MB body limit.
  return Math.floor((30_000_000 - 64 * 1024) * 3 / 4);
}

export function transcriptionMediaType(file: File): string | undefined {
  const type = file.type.split(';')[0].toLowerCase();
  const ext = file.name.split('.').at(-1)?.toLowerCase() ?? '';
  return (Object.hasOwn(mediaTypes, ext) ? mediaTypes[ext] : undefined) ?? (/^audio\/[\w.+-]+$/.test(type) ? type : undefined);
}

const openAILive = /^openai\/gpt-live-transcribe(?:-\d{4}-\d{2}-\d{2})?$/;
const openAIWhisper = /^openai\/gpt-realtime-whisper(?:-\d{4}-\d{2}-\d{2})?$/;
const openAILegacyLive = /^openai\/gpt-realtime(?:-[\w-]+)?-transcribe(?:-|$)/;
const openAIDualTranscription = 'openai/gpt-transcribe';
const morphModels = new Set(['morph/morph-transcribe-live', 'morph/morph-transcribe']);
const googleLiveSocket = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const deepgramLiveSocket = 'wss://api.deepgram.com/v1/listen';
const breadSocket = 'wss://api.breadtts.com/v1/audio/transcriptions/stream';
const assemblyAILiveSockets = ['wss://streaming.assemblyai.com/v3/ws', 'wss://streaming.eu.assemblyai.com/v3/ws'];
const assemblyAIFixedModels = new Set(['assemblyai/assemblyai-stt-3-7-realtime', 'assemblyai/assemblyai-stt-3-7-realtime-agent', 'assemblyai/universal-3-6-pro']);
const deepLModel = /^deepl\/voice-realtime(?:\/translate-to\/([a-z]{2,3}(?:-[a-z0-9]{2,8})*))?$/i;
const togetherBatch = new Set(['together/openai/whisper-large-v3', 'together/nvidia/parakeet-tdt-0.6b-v3']);
const togetherLive = new Set([...togetherBatch, 'together/nvidia/nemotron-3-asr-streaming-0.6b', 'together/nvidia/nemotron-3.5-asr-streaming-0.6b']);
export const deepLTargetLanguage = (model: string) => deepLModel.exec(model)?.[1]?.toLowerCase();

function googleLiveTranscription(model: string) {
  return model === 'google/gemini-3.5-transcribe-live' || model === 'google/gemini-transcribe-live-1';
}

export function isLiveTranscriptionModel(model: string, catalogRealtime = false) {
  if (model.startsWith('aquavoice/')) return model === 'aquavoice/dictation';
  if (/^(reson8|returnzero)\//.test(model)) return liveTranscriptionProvider(model) === 'reson8';
  if (model.startsWith('plotweaver/')) return liveTranscriptionProvider(model) === 'plotweaver';
  if (model.startsWith('fourhz/')) return liveTranscriptionProvider(model) === 'fourhz';
  if (model.startsWith('kittenml/')) return liveTranscriptionProvider(model) === 'kittenml';
  if (model.startsWith('meetwave/')) return liveTranscriptionProvider(model) === 'meetwave';
  if (/^(superagentslabs|vatistech)\//.test(model)) return liveTranscriptionProvider(model) === 'vatistech';
  if (model.startsWith('sm/') || model.startsWith('shihab/')) return model === 'shihab/shihab-asr-v1';
  return !!liveTranscriptionProvider(model) || (catalogRealtime && /^[a-z0-9-]+\/.+$/u.test(model));
}

export function liveTranscriptionProvider(model: string) {
  if (model === 'aquavoice/dictation') return 'aquavoice';
  if (model === 'reson8/rumble-2' || model === 'reson8/resonant-1') return 'reson8';
  if (model === 'plotweaver/storm-asr-2.0') return 'plotweaver';
  if (model === 'fourhz/fourhz-focus' || model === 'fourhz/fourhz-spectrum') return 'fourhz';
  if (model === 'kittenml/kitten-asr-pro-enhanced') return 'kittenml';
  if (model === 'duudlaga/duudlaga-stt-1') return 'duudlaga';
  if (model === 'voicelab/stt' || model === 'voicelab/sado-v2-live') return 'voicelab';
  if (/^meetwave\/realtime(?:\/(?:en|es|pt|ru|de|fr|it))?$/.test(model)) return 'meetwave';
  if (/^vatistech\/vatis_[a-z0-9_]+_realtime$/.test(model)) return 'vatistech';
  if (model === 'shihab/shihab-asr-v1') return 'shihab';
  if (/^speechall\/[\w.-]+\.[\w.-]+$/.test(model)) return 'speechall';
  if (addisScribeModel.test(model)) return 'addisai';
  if (model === 'giggy/giggy-stt') return 'giggy';
  if (model === openAIDualTranscription || openAITranscriptionSocket(model) || openAILegacyLive.test(model)) return 'openai';
  if (morphModels.has(model)) return 'morph';
  if (togetherLive.has(model)) return 'together';
  if (model === 'gladia/solaria-3') return 'gladia';
  if (googleLiveTranscription(model)) return 'google';
  if (model === 'deepgram/nova-3' || model === 'deepgram/nova-2') return 'deepgram';
  if (assemblyAIFixedModels.has(model)) return 'assemblyai';
  if (/^elevenlabs\/(?:scribe_v2_realtime(?:_turbo|_lite)?|scribe_v3_live)$/.test(model)) return 'elevenlabs';
  if (model.length <= 96 && /^soniox\/stt-rt-[a-z0-9][a-z0-9._-]*$/.test(model)) return 'soniox';
  if (/^mistral\/voxtral-mini-transcribe-realtime-(?:2602|3|3-0)$/.test(model)) return 'mistral';
  if (model.length <= 96 && deepLModel.test(model)) return 'deepl';
  if (model === 'palabraai/stt') return 'palabraai';
  if (model === 'breadtts/bread-stt-1') return 'breadtts';
  if (model === 'voicemaker/transcribe') return 'voicemaker';
  if (model === 'aircapsai/aircaps-live-1' || model === 'aircapsai/a5s-streaming-v1') return 'aircapsai';
  if (/^fishaudio\/transcribe-stream-[12]$/.test(model)) return 'fishaudio';
  if (/^speechmatics\/(?:standard|enhanced|melia-1|oak-1|linden-1)$/.test(model)) return 'speechmatics';
  if (model === 'smallestai/pulse' || model === 'smallestai/pulse-2') return 'smallestai';
  if (/^cartesia\/transcription\/realtime\/(?:(?:auto|manual)\/ink-(?:2|preview)|manual\/ink-whisper)$/.test(model)) return 'cartesia';
}

export function usesTranscriptionWebSocket(model: string, catalogRealtime = false) {
  if (model.startsWith('kittenml/')) return false;
  if (model === 'voicelab/sado-v2-live') return false;
  const provider = liveTranscriptionProvider(model);
  if (!provider) return isLiveTranscriptionModel(model, catalogRealtime);
  return provider === 'openai' ? openAITranscriptionSocket(model) : provider !== undefined && provider !== 'together';
}

export function openAITranscriptionSocket(model: string) {
  return openAILive.test(model) || openAIWhisper.test(model);
}

export function morphTranscriptionAudio(native?: TranscriptionConfig) {
  const input = object(object(native?.audio).input);
  const rate = object(input.format).rate ?? 24000;
  if (rate !== 16000 && rate !== 24000) throw new GatewayError('Morph requires 16 or 24 kHz PCM audio.');
  const turnDetection = input.turn_detection === undefined ? null : input.turn_detection;
  return { rate, turnDetection };
}

export function openAITranscriptionSession(model: string, language?: string, native?: TranscriptionConfig) {
  const socket = openAITranscriptionSocket(model);
  const morph = morphModels.has(model) ? morphTranscriptionAudio(native) : undefined;
  const { audio: rawAudio, ...config } = native ?? {};
  for (const key of Object.keys(config)) if (['type', 'model', 'tools', 'tool_choice', 'headers', 'authorization', 'api_key', 'api-key'].includes(key.toLowerCase())) delete config[key];
  const audio = object(rawAudio), input = object(audio.input);
  const transcription = object(input.transcription);
  const hint = language && (!morph || (!Object.hasOwn(transcription, 'language') && !Object.hasOwn(transcription, 'languages')))
    ? openAILive.test(model) ? { languages: [language] } : { language } : {};
  return { ...config, type: 'transcription', audio: { ...audio, input: { ...input,
    ...(morph ? { format: { ...object(input.format), type: 'audio/pcm', rate: morph.rate } }
      : socket ? { format: { type: 'audio/pcm', rate: 24000 } } : {}),
    transcription: { ...hint, ...transcription, model },
    turn_detection: morph ? morph.turnDetection : socket ? null : { type: 'server_vad' },
  } } };
}

export function googleLiveTranscriptionSetup(model: string, config?: GoogleLiveTranscriptionConfig | string) {
  const { languageCodes = [], mode = 'VERBATIM', customVocabulary, sourceText, ...extras } = typeof config === 'string' ? { languageCodes: [config] } : config ?? {};
  return { model: `models/${model.slice('google/'.length)}`, generationConfig: { responseModalities: ['TEXT'] },
    inputAudioTranscription: { ...extras, languageCodes, mode, ...(customVocabulary?.length ? { customVocabulary } : {}),
      ...(mode === 'SMART' && sourceText ? { sourceText } : {}) } };
}

export function supportsFileTranscription(_route: GatewayTranscriptionEndpoint, model: { id?: string; type?: string; tags?: readonly string[] }) {
  return model.type === 'transcription' && model.id !== 'voicelab/sado-v2-live';
}

export function openAITranscriptionFormats(model: string): readonly string[] {
  if (model === 'kittenml/kitten-asr-pro-enhanced' || model.startsWith('qevron/')) return ['verbose_json', 'json', 'text', 'srt', 'vtt'];
  if (model === 'meetwave/batch' || model.startsWith('fluence/')) return ['verbose_json', 'json', 'text', 'srt', 'vtt'];
  if (model === 'openai/whisper-1' || model === 'moses/stt' || model.startsWith('breadtts/') || /^sm\/sm-asr-v[12]$/.test(model)) return ['verbose_json', 'json', 'text', 'srt', 'vtt'];
  if (model === 'readaloudai/speech-to-text') return ['verbose_json', 'json', 'text'];
  if (model.includes('transcribe-diarize')) return ['diarized_json', 'json', 'text'];
  return ['json', 'text'];
}

export const deepgramTranscriptionSwitches = ['detect_language', 'smart_format', 'punctuate', 'diarize', 'utterances', 'numerals', 'profanity_filter', 'mip_opt_out'] as const;

function fileOptions(route: GatewayTranscriptionEndpoint, model: string, settings: TranscriptionOptions) {
  const provider = model.split('/')[0];
  const config = settings.providerOptions?.[provider] ?? {};
  const native = route === '/v1/audio/transcriptions';
  const batch = route === '/api/transcriptions';
  const owned = new Set(['model', 'file', 'audio', 'inputaudioformat', 'mediatype', 'headers', 'authorization', 'api_key', 'api-key', 'x-api-key']);
  const options: TranscriptionConfig = Object.fromEntries(Object.entries(config).filter(([key, value]) => value !== undefined && !owned.has(key.toLowerCase())));
  if (options.language === undefined && settings.language?.trim()) options.language = settings.language.trim();
  if (typeof options.language === 'string') options.language = options.language.trim() || undefined;
  // These providers use the native format to control upstream timing detail; the gateway still returns the SDK shape.
  if (!native && !(batch && (provider === 'openrouter' || provider === 'cohere'))) delete options.response_format;
  if (provider === 'openai') {
    const diarized = model.includes('transcribe-diarize');
    if (!diarized) {
      if (options.prompt === undefined && settings.prompt?.trim()) options.prompt = settings.prompt.trim();
    } else {
      delete options.prompt;
      delete options.temperature;
      if ((native || batch) && options.chunking_strategy === undefined) options.chunking_strategy = 'auto';
    }
    const formats = openAITranscriptionFormats(model);
    if (native) options.response_format = typeof config.response_format === 'string' && formats.includes(config.response_format) ? config.response_format : formats[0];
    const timestamps = config['timestamp_granularities[]'];
    delete options['timestamp_granularities[]'];
    if (model === 'openai/whisper-1' && (batch || options.response_format === 'verbose_json') && Array.isArray(timestamps)) {
      const allowed = timestamps.filter(value => value === 'word' || value === 'segment');
      // The SDK adapter accepts one multipart value per key; native multipart supports repetition.
      if (allowed.length) options['timestamp_granularities[]'] = native ? allowed : allowed[0];
    }
  } else if (provider === 'together') {
    if (model === 'together/openai/whisper-large-v3') {
      if (options.prompt === undefined && settings.prompt?.trim()) options.prompt = settings.prompt.trim();
    } else delete options.prompt;
    if (options.diarize === undefined && settings.diarization) options.diarize = true;
  } else if (provider === 'deepgram') {
    delete options[model.startsWith('deepgram/nova-3') ? 'keywords' : 'keyterm'];
    if (options.detect_language === true) delete options.language;
  } else if (provider === 'gladia') {
    if (batch && options.diarization === undefined && settings.diarization) options.diarization = true;
  } else if (provider === 'meetwave') {
    if (options.speakers === undefined && settings.diarization) options.speakers = true;
  } else if (provider === 'returnzero') {
    if (options.use_diarization === undefined && settings.diarization) options.use_diarization = true;
  } else if (provider === 'aquavoice' || provider === 'reson8' || provider === 'fishaudio' || provider === 'vatistech' || provider === 'superagentslabs') {
    if (options.diarize === undefined && settings.diarization) options.diarize = true;
    if (provider === 'aquavoice' && native && options.diarize === true) options.response_format ??= 'diarized_json';
  } else if (provider === 'addisai') {
    if (route !== '/api/transcriptions/stream' && options.speakers === undefined && settings.diarization) options.speakers = true;
  } else if (provider === 'voicemaker') {
    if (options.diarization === undefined && settings.diarization) options.diarization = true;
  } else if (provider === 'breadtts') {
    if (native && Array.isArray(options.vocabulary)) options.vocabulary = JSON.stringify(options.vocabulary);
    if (native) {
      const formats = openAITranscriptionFormats(model);
      options.response_format = typeof config.response_format === 'string' && formats.includes(config.response_format) ? config.response_format : formats[0];
    }
    if (!batch && options.response_format !== 'verbose_json') delete options['timestamp_granularities[]'];
  } else if (provider === 'navana' && !Object.hasOwn(config, 'language')) {
    delete options.language;
  }
  if (native && provider !== 'openai' && provider !== 'breadtts' && provider !== 'cohere')
    options.response_format ??= provider === 'plotweaver' || provider === 'aiand' || provider === 'khayaai' || provider === 'navana' || provider === 'soynade' ? 'json' : 'verbose_json';
  return options;
}

async function base64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const pieces: string[] = [];
  // Each piece is a multiple of 3 bytes so only the last piece contains padding.
  for (let i = 0; i < bytes.length; i += 24576) pieces.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  return pieces.join('');
}

export async function transcriptionBody(route: GatewayTranscriptionEndpoint, model: string, file: File, settings: TranscriptionOptions): Promise<RequestInit> {
  const provider = model.split('/')[0];
  const mediaType = transcriptionMediaType(file);
  if (!mediaType || !file.size) throw new GatewayError('Choose a supported, nonempty audio file.');
  if (file.size > transcriptionUploadLimit(route)) throw new GatewayError('This audio file exceeds the upload limit.');
  const options = fileOptions(route, model, settings);
  if (route === '/v1/audio/transcriptions') {
    const body = new FormData();
    body.set('model', model);
    body.set('file', file.slice(0, file.size, mediaType), file.name);
    for (const [key, value] of Object.entries(options)) {
      if (Array.isArray(value) && provider !== 'khayaai' && provider !== 'navana')
        for (const item of value) body.append(key, typeof item === 'string' ? item : JSON.stringify(item));
      else if (value !== undefined) body.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    }
    return { body, headers: { accept: options.response_format === 'vtt' ? 'text/vtt' : options.response_format === 'srt' || options.response_format === 'text' ? 'text/plain' : 'application/json' } };
  }
  const stream = route === '/api/transcriptions/stream';
  return {
    body: JSON.stringify({ model, audio: await base64(file), ...(stream ? { inputAudioFormat: { type: mediaType } } : { mediaType,
      ...(settings.timestampGranularities?.length && { timestampGranularities: settings.timestampGranularities }) }),
      ...(Object.keys(options).length ? { providerOptions: { [provider]: options } } : {}) }),
    headers: { 'content-type': 'application/json', accept: stream ? 'text/event-stream' : 'application/json' },
  };
}

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function segments(value: unknown, allowSpeaker: boolean): TranscriptSegment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    const { text, startSecond, endSecond, start = startSecond, end = endSecond, speaker } = object(item);
    return typeof text === 'string' && typeof start === 'number' && typeof end === 'number' && Number.isFinite(start) && Number.isFinite(end)
      ? [{ text, startSecond: start, endSecond: end, speaker: allowSpeaker && (typeof speaker === 'string' || typeof speaker === 'number') ? String(speaker) : undefined }] : [];
  });
}

export function readTranscript(payload: unknown, native = false, model?: string): Transcript {
  const wire = object(payload);
  const { text, language, durationInSeconds, duration = durationInSeconds, segments: raw, providerMetadata } = wire;
  if (typeof text !== 'string') throw new GatewayError('The gateway returned an unreadable transcript.');
  // Vercel segments are contract-locked. Speakers come only from native output or provider metadata.
  const metadata = object(providerMetadata);
  const google = object(metadata.google);
  const addisai = object(metadata.addisai);
  const nativeReadAloud = native && model === 'readaloudai/speech-to-text';
  const readaloudai = nativeReadAloud ? wire : object(metadata.readaloudai);
  const moses = object(metadata.moses);
  const pyai = native && model === 'pyai/pyai-hear' ? wire : object(metadata.pyai);
  const whissle = native && model?.startsWith('whissle/') ? wire : object(metadata.whissle);
  const modulate = object(metadata.modulate);
  const aquavoice = native && model === 'aquavoice/avalon-2' ? wire : object(metadata.aquavoice);
  const reson8 = object(metadata.reson8), returnzero = object(metadata.returnzero);
  const utterances = reson8.segments ?? object(returnzero.results).utterances;
  const giggy = object(metadata.giggy);
  const scribe = object(object(addisai.response).data);
  const offset = (value: unknown) => typeof value === 'string' && /^\d+(?:\.\d+)?s$/.test(value) ? Number(value.slice(0, -1)) : NaN;
  const words = Array.isArray(google.annotations) ? google.annotations.flatMap(annotation => {
    const word = object(annotation), startSecond = offset(word.start_offset), endSecond = offset(word.end_offset);
    if (word.type !== 'word_info' || typeof word.text !== 'string' || !Number.isFinite(startSecond) || !Number.isFinite(endSecond) || endSecond < startSecond) return [];
    return [{ text: word.text, startSecond, endSecond, ...(typeof word.speaker === 'string' && { speaker: word.speaker }) }];
  }) : [];
  const meetwave = object(metadata.meetwave);
  const voicelab = object(metadata.voicelab), duudlaga = object(metadata.duudlaga);
  const providerSegments = Array.isArray(aquavoice.turns) ? segments(aquavoice.turns, true) : Array.isArray(utterances) ? segments(utterances.map(item => {
    const { text, msg, start_ms, start_at, duration_ms, duration, speaker_id, spk } = object(item);
    const start = start_ms ?? start_at, length = duration_ms ?? duration;
    if (typeof start !== 'number' || typeof length !== 'number' || start < 0 || length < 0) return {};
    return { text: text ?? msg, speaker: speaker_id ?? spk, start: start / 1000, end: (start + length) / 1000 };
  }), true) : Array.isArray(voicelab.segments) ? segments(voicelab.segments.map(item => {
    const { text, speaker, start_ms, end_ms } = object(item);
    return { text, speaker, start: typeof start_ms === 'number' ? start_ms / 1000 : undefined, end: typeof end_ms === 'number' ? end_ms / 1000 : undefined };
  }), true) : meetwave.transcript ? segments(object(meetwave.transcript).segments, true)
    : whissle.segments ? segments(whissle.segments, whissle.diarized === true)
    : scribe.segments ? segments(scribe.segments, true)
    : Object.keys(readaloudai).length ? segments(object(readaloudai.speakers).utterances ?? readaloudai.segments, true)
    : Array.isArray(moses.segments) ? segments(moses.segments, true)
    : Array.isArray(modulate.utterances) ? segments(modulate.utterances.map(value => {
      const { text, speaker, start_ms, duration_ms } = object(value);
      return { text, speaker, start: typeof start_ms === 'number' ? start_ms / 1000 : undefined,
        end: typeof start_ms === 'number' && typeof duration_ms === 'number' ? (start_ms + duration_ms) / 1000 : undefined };
    }), true)
    : native ? [] : words.length ? words : segments(object(metadata.gladia).utterances ?? object(metadata.openai).segments, true);
  const cost = object(metadata.gateway).cost ?? (native && !/^(aiand|qevron|kittenml)\//.test(model ?? '') ? wire.cost : undefined);
  const kittenml = native && model?.startsWith('kittenml/') ? wire : object(metadata.kittenml);
  const saved = { ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 && { gateway: { cost } }),
    ...(Object.keys(kittenml).length && { kittenml }),
    ...(Object.keys(aquavoice).length && { aquavoice }),
    ...(Object.keys(reson8).length && { reson8 }), ...(Object.keys(returnzero).length && { returnzero }),
    ...(Array.isArray(google.annotations) && { google }), ...(Object.keys(addisai).length && { addisai }),
    ...(!native && Object.keys(whissle).length && { whissle }), ...(!native && Object.keys(readaloudai).length && { readaloudai }),
    ...(!native && Object.keys(moses).length && { moses }), ...(!native && Object.keys(pyai).length && { pyai }),
    ...(Object.keys(voicelab).length && { voicelab }), ...(Object.keys(duudlaga).length && { duudlaga }),
    ...(native && model?.startsWith('fourhz/') ? { fourhz: wire } : metadata.fourhz != null ? { fourhz: object(metadata.fourhz) } : {}),
    ...(Object.keys(meetwave).length && { meetwave }), ...(Object.keys(giggy).length && { giggy }), ...(Object.keys(modulate).length && { modulate }) };
  const seconds = duration ?? whissle.duration_seconds ?? readaloudai.audio_duration_secs ?? pyai.duration_seconds;
  const locale = language ?? readaloudai.language_code;
  const rawWords = Array.isArray(aquavoice.turns) ? aquavoice.turns.flatMap(item => {
    const { speaker, words } = object(item);
    return Array.isArray(words) ? words.map(word => ({ ...object(word), speaker })) : [];
  }) : [wire.words, scribe.words, readaloudai.words, moses.words, pyai.words].find(Array.isArray);
  const usage = usageObject(wire.usage);
  const result: Transcript = { text, segments: providerSegments.length ? providerSegments : segments(raw, native && (whissle !== wire || whissle.diarized === true)),
    durationInSeconds: typeof seconds === 'number' ? seconds : undefined, language: typeof locale === 'string' ? locale : undefined,
    ...(rawWords && { words: rawWords }), ...(usage && { usage }),
    ...(Object.keys(saved).length && { providerMetadata: saved }) };
  return { ...result, transcriptionResponse: native
    ? transcriptionResult(result, model, new Date().toISOString(), payload)
    : wire.response && typeof wire.response === 'object' ? { ...wire, response: mediaResponseDetails(object(wire.response)) } : wire };
}

const usageObject = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** Older library entries may have these fields only in the retained response. */
export function transcriptionDetails(transcript: Transcript) {
  const result = transcript.transcriptionResponse;
  const body = object(object(result?.response).body);
  return {
    words: [transcript.words, result?.words, body.words].find((value): value is readonly unknown[] => Array.isArray(value) && value.length > 0),
    usage: usageObject(transcript.usage) ?? usageObject(result?.usage) ?? usageObject(body.usage),
  };
}

export function transcriptionResult({ text, segments, words, usage, language, durationInSeconds, providerMetadata }: Transcript,
  model?: string, timestamp?: string, body?: unknown): Record<string, unknown> {
  return { text, segments, ...(words && { words }), ...(usage && { usage }), language, durationInSeconds, providerMetadata, warnings: [],
    response: { modelId: model, timestamp, body } };
}

export function readNativeTranscript(text: string, format: string, model?: string): Transcript {
  const complete = (result: Transcript) => ({ ...result, transcriptionResponse: transcriptionResult(result, model, new Date().toISOString(), text) });
  if (format === 'text') return complete({ text, segments: [] });
  const seconds = (value: string) => value.replace(',', '.').split(':').reduce((n, part) => n * 60 + Number(part), 0);
  const segments = text.trim().split(/\r?\n[\t ]*\r?\n/).flatMap(block => {
    const lines = block.split(/\r?\n/);
    const cue = lines.findIndex(line => /^\d[\d:.,]+\s+-->\s+\d/.test(line));
    if (cue < 0) return [];
    const [start, , end] = lines[cue].split(/\s+/);
    return [{ text: lines.slice(cue + 1).join(' '), startSecond: seconds(start), endSecond: seconds(end) }];
  });
  return complete({ text: segments.map(segment => segment.text).join(' '), segments });
}

export async function readTranscriptStream(response: Response, preview: (text: string) => void, signal?: AbortSignal, model?: string): Promise<Transcript> {
  await expectEventStream(response);
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new GatewayError('The transcription stream did not return a body.');
  let buffer = '', text = '';
  let data: string[] = [];
  let details: Record<string, unknown> = { modelId: model, timestamp: new Date().toISOString() };
  let kittenFinal: Transcript | undefined;
  let warnings: unknown = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      buffer += value;
      let index: number;
      while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (line.startsWith('data:')) { data.push(line.slice(5).replace(/^ /, '')); continue; }
        if (line || !data.length) continue;
        const frame = data.join('\n');
        data = [];
        if (frame === '[DONE]' && kittenFinal) return kittenFinal;
        if (frame === '[DONE]') throw new GatewayError('The transcription stream ended before a final transcript arrived.');
        let part: Record<string, unknown>;
        try { part = object(JSON.parse(frame)); }
        catch { throw new GatewayError('The transcription stream returned an unreadable event.'); }
        if (part.type === 'error') throw new GatewayError('The transcription stream failed.');
        const { type, ...fields } = part;
        if (type === 'response-metadata') details = { ...details, ...fields };
        if (type === 'stream-start' && Array.isArray(fields.warnings)) warnings = fields.warnings;
        if (type === 'transcript.text.done' && model?.startsWith('kittenml/')) {
          kittenFinal = readTranscript({ ...fields, text: fields.text ?? fields.clean_text }, true, model);
          continue;
        }
        if (type === 'finish' || type === 'transcript.text.done')
          return readTranscript({ segments: [], ...fields, warnings: fields.warnings ?? warnings, response: fields.response ?? details }, false, model);
        if (part.type === 'transcript-delta' || part.type === 'transcript.text.delta') {
          if (typeof part.delta === 'string') { text += part.delta; preview(text); }
        } else if (part.type === 'transcript-partial' && typeof part.text === 'string') preview([text, part.text].filter(Boolean).join(' '));
        else if (part.type === 'transcript-final' && typeof part.text === 'string') { text = [text, part.text].filter(Boolean).join(' '); preview(text); }
      }
      if (buffer.length + data.reduce((size, line) => size + line.length, 0) > 4_000_000) throw new GatewayError('The transcription stream returned an oversized event.');
    }
    throw new GatewayError('The transcription stream ended before a final transcript arrived.');
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export function speechmaticsRegion(region?: string) {
  const selected = region ?? 'global';
  if (!['global', 'eu', 'us', 'au'].includes(selected)) throw new GatewayError('Choose a supported Speechmatics region.');
  return selected;
}

export function readLiveTranscriptionCredential(model: string, payload: unknown, language?: string, region?: string,
  addis?: TranscriptionConfig, catalogRealtime = false): LiveTranscriptionCredential {
  const provider = liveTranscriptionProvider(model);
  if (provider === 'addisai' && typeof addis?.request_id === 'string') return { provider, speakers: addis.speakers === true,
    session: { ...addisTicket(payload, addisScribeSocket), requestId: addis.request_id, maxAudioSeconds: 900,
      backend: addis.backend === 'standard' ? 'standard' : 'turbo', chunk: addis.chunk === '1120ms' ? '1120ms' : '320ms',
      language: addisScribeModel.exec(model)?.[1] as AddisScribeLanguage } };
  const { value, url, token, expires_at, expiresAt = expires_at } = object(payload);
  if (provider === 'fourhz') {
    if (url !== `wss://api.fourhz.ai/v1/asr/realtime?speech_model=${model.split('/')[1]}` || typeof token !== 'string' ||
      !/^\S{1,8192}$/.test(token) || typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt * 1000 <= Date.now())
      throw new GatewayError('Invalid 4Hz microphone credential.');
    const socket = new URL(url as string);
    const options = addis ?? {};
    const focus = model === 'fourhz/fourhz-focus';
    if (focus && (typeof options.fourhz_enrollment_id !== 'string' || !options.fourhz_enrollment_id.trim()))
      throw new GatewayError('Focus requires an enrollment ID.');
    for (const field of focus ? ['fourhz_enrollment_id', 'speaker_vad'] : ['language_code', 'keyterms_prompt', 'cleanup_level',
      'translate_mode', 'cleanup_text_emotion', 'hotword_pool_id', ...(options.translate_mode === true ? ['target_language'] : [])]) {
      const option = options[field] ?? (field === 'language_code' && language !== 'auto' ? language : undefined);
      if (Array.isArray(option)) socket.searchParams.set(field, option.join(','));
      else if (typeof option === 'boolean' || typeof option === 'string' && option.trim()) socket.searchParams.set(field, String(option));
    }
    socket.searchParams.set('token', token);
    return { provider, url: socket.href };
  }
  if (provider === 'kittenml' && url === 'https://api.kittenml.com/v1/realtime/calls' && typeof token === 'string'
      && /^ek_[!-~]{1,4096}$/.test(token) && typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt)
      && expiresAt > Date.now() / 1000 && expiresAt <= Date.now() / 1000 + 305) return { provider, secret: token };
  if (model === 'voicelab/sado-v2-live') {
    const { iceServers, iceTransportPolicy } = object(object(object(payload).providerMetadata).voicelab);
    if (!Array.isArray(iceServers) || !iceServers.length || !iceServers.every(server => {
      const { urls, username, credential } = object(server);
      return typeof username === 'string' && typeof credential === 'string' && !credential.startsWith('vlk_') &&
        [urls].flat().every(item => typeof item === 'string' && /^turns?:[^\s@]+$/.test(item));
    }) || (iceTransportPolicy !== 'relay' && iceTransportPolicy !== 'all')) throw new GatewayError('Invalid VoiceLab ICE configuration.');
    return { provider: 'sado', config: { iceServers, iceTransportPolicy } };
  }
  if (provider === 'duudlaga' || provider === 'voicelab') {
    const socket = provider === 'duudlaga' ? 'wss://api.duudlaga.dev/v1/stt/stream' : 'wss://api.voicelab.uz/v1/stt/stream';
    if (url !== socket || typeof token !== 'string' || !/^[!-~]{1,8192}$/.test(token) || token.startsWith('vlk_') ||
        (provider === 'duudlaga' && !/^dst_[\w.-]+$/.test(token)) || typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt * 1000 <= Date.now())
      throw new GatewayError('Invalid or expired microphone credential.');
    return { provider, url: socket, secret: token };
  }
  if (provider === 'meetwave') {
    if (url !== 'wss://stream.meetwave.io/v1/stream' || typeof token !== 'string' || !/^mwst_[\w.~-]{1,4091}$/.test(token) ||
        typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt * 1000 <= Date.now())
      throw new GatewayError('Invalid or expired MeetWave ticket.');
    return { provider, url, secret: token };
  }
  if (provider === 'vatistech') {
    if (url !== `wss://api.eu.vatis.tech/v1/speech-to-text/realtime?model_id=${model.split('/')[1]}` || typeof token !== 'string' ||
      !/^vatis_tk_[A-Za-z0-9._~-]{1,4096}$/.test(token) || typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) ||
      expiresAt * 1000 <= Date.now()) throw new GatewayError('Invalid or expired Vatis Tech ticket.');
    return { provider, url, secret: token };
  }
  if (typeof expiresAt === 'number' && expiresAt * 1000 <= Date.now()) throw new GatewayError('The microphone session credential expired. Start again.');
  if (provider === 'speechall' && typeof url === 'string' && typeof token === 'string' && /^[!#$%&'*+.\w^`|~-]{1,4096}$/.test(token)
      && typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && expiresAt <= Date.now() / 1000 + 65) {
    const target = new URL('wss://api.speechall.com/v1/transcribe');
    target.searchParams.set('model', model.slice('speechall/'.length));
    target.searchParams.set('language', language?.trim() || 'en');
    target.searchParams.set('output_format', 'json');
    if (url === target.href) return { provider, url, secret: token };
  }
  if (provider === 'shihab' && url === 'wss://api.shihab.co.uk/v1/listen/stream' && typeof token === 'string'
      && /^sht_[\w.-]{1,4092}$/.test(token) && typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt)
      && expiresAt <= Date.now() / 1000 + 65) {
    const target = new URL(url);
    target.search = new URLSearchParams({ model: 'shihab-asr-v1', encoding: 'linear16', sample_rate: '16000', channels: '1',
      interim_results: 'true', language: language && language !== 'auto' ? language : 'ar' }).toString();
    return { provider, url: target.href, secret: token };
  }
  if (!provider && catalogRealtime && isLiveTranscriptionModel(model, true) && typeof url === 'string' && typeof token === 'string' && /^\S{1,4096}$/.test(token)
      && typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && expiresAt <= Date.now() / 1000 + 65) {
    let target: URL | undefined;
    try { target = new URL(url); } catch { /* Invalid broker target. */ }
    // The destination is supplied by the authenticated Gateway, never by provider options.
    if (target?.protocol === 'wss:' && target.pathname === '/v1/audio/realtime' && target.hostname && !target.port
        && !target.username && !target.password && !target.search && !target.hash) {
      target.searchParams.set('ticket', token);
      return { provider: 'ticketed-binary', url: target.href };
    }
  }
  if (provider === 'giggy' && url === giggySttSocket && validGiggyToken(token, expiresAt)) return { provider, url, secret: token };
  if (provider === 'openai' && typeof value === 'string' && value.trim()) return { provider, secret: value };
  if (provider === 'morph' && typeof value === 'string' && /^ek_[0-9a-fA-F]{32}$/.test(value) &&
      typeof expires_at === 'number' && Number.isSafeInteger(expires_at) && expires_at * 1000 > Date.now()) {
    const nativeModel = model.slice('morph/'.length);
    return { provider, secret: value, url: `wss://api.morphllm.com/v1/realtime?intent=transcription&model=${nativeModel}` };
  }
  if (provider === 'voicemaker' && url === 'wss://api.myvoicemaker.ai/dev/v1/transcribe/stream' && typeof token === 'string'
      && /^vmst_[\w.-]{1,4091}$/.test(token) && typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt)
      && expiresAt <= Date.now() / 1000 + 305) return { provider, url, secret: token };
  if (provider === 'aquavoice') {
    if (url !== 'wss://api.aquavoice.com/v1/dictations/ws' || typeof token !== 'string' || !/^aqcs_[\w.-]{1,8192}$/.test(token) ||
        typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() / 1000 || expiresAt > Date.now() / 1000 + 65)
      throw new GatewayError('Invalid Aqua Voice credential.');
    return { provider, url, secret: token };
  }
  if (provider === 'reson8') {
    if (url !== 'wss://api.reson8.dev/v1/speech-to-text/realtime' || typeof token !== 'string' || !/^[\w.-]{1,8192}$/.test(token)
      || typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() / 1000 || expiresAt > Date.now() / 1000 + 605)
      throw new GatewayError('Invalid Reson8 credential.');
    return { provider, url, secret: token };
  }
  if (provider === 'plotweaver' && url === 'wss://api.plotweaver.app/v1/transcriptions/stream' && typeof token === 'string'
      && /^pw_tmp_[A-Za-z0-9._-]{1,4096}$/.test(token) && typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt)
      && expiresAt > Date.now() / 1000 && expiresAt <= Date.now() / 1000 + 65) return { provider, url, secret: token };
  if (provider === 'aircapsai' && url === 'wss://api.aircaps.com/v1/realtime' && typeof token === 'string'
      && /^aircaps_rt_[A-Za-z0-9_-]{1,1024}$/.test(token) && typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt)
      && expiresAt <= Date.now() / 1000 + 65) return { provider, url, secret: token };
  if (provider === 'breadtts' && url === breadSocket && typeof token === 'string' && /^rt_[!#$%&'*+.\w^`|~-]{1,4093}$/.test(token)
      && typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && expiresAt <= Date.now() / 1000 + 65) return { provider, url, secret: token };
  if (provider === 'together' && typeof value === 'string' && /^[!-~]{1,8192}$/.test(value) && Number.isSafeInteger(expiresAt))
    return { provider, model: model.slice('together/'.length), secret: value };
  if (provider === 'fishaudio' && typeof token === 'string' && /^ek-fish-[\w.-]{1,4090}$/.test(token) &&
      typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && expiresAt > Date.now() / 1000 &&
      url === `wss://api.fish.audio/v1/asr/realtime?model=${model.slice('fishaudio/'.length)}`)
    return { provider, url, secret: token };
  if ((provider === 'deepl' || provider === 'palabraai') && typeof token === 'string' && /^\S{1,8192}$/.test(token) &&
      typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && typeof url === 'string') {
    if (provider === 'palabraai' && url === 'wss://stream.palabra.ai/asr/v1/speech-to-text/stream') return { provider, url, secret: token };
    if (provider === 'deepl') {
      let target: URL | undefined;
      try { target = new URL(url); } catch { /* Invalid upstream URL. */ }
      if (target?.protocol === 'wss:' && target.hostname.endsWith('.deepl.com') && !target.port && !target.username && !target.password && !target.hash)
        return { provider, url: target.href, secret: token };
    }
  }
  if (provider === 'google' && url === googleLiveSocket && typeof token === 'string' && /^\S{1,4096}$/.test(token) &&
      typeof expiresAt === 'number' && Number.isFinite(expiresAt)) {
    const target = new URL(googleLiveSocket);
    target.searchParams.set('access_token', token);
    return { provider, url: target.href };
  }
  if ((provider === 'deepgram' || provider === 'assemblyai') && typeof token === 'string' &&
      typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt)) {
    const native = model.slice(provider.length + 1);
    if (provider === 'deepgram' && /^[\w.-]{1,4096}$/.test(token)) {
      const target = new URL(deepgramLiveSocket);
      target.searchParams.set('model', native);
      if (url === target.href) {
        target.searchParams.set('encoding', 'linear16');
        target.searchParams.set('sample_rate', '16000');
        target.searchParams.set('channels', '1');
        target.searchParams.set('interim_results', 'true');
        target.searchParams.set('punctuate', 'true');
        if (language) target.searchParams.set('language', language);
        return { provider, url: target.href, secret: token };
      }
    }
    if (provider === 'assemblyai' && /^\S{1,4096}$/.test(token)) for (const socket of assemblyAILiveSockets) {
      const target = new URL(socket);
      target.searchParams.set('sample_rate', '16000');
      target.searchParams.set('speech_model', native);
      if (url === target.href) {
        target.searchParams.set('encoding', 'pcm_s16le');
        target.searchParams.set('language_detection', 'true');
        if (language && language !== 'auto' && model === 'assemblyai/universal-3-6-pro') target.searchParams.set('language_codes', JSON.stringify([language]));
        target.searchParams.set('token', token);
        return { provider, url: target.href };
      }
    }
  }
  if (provider === 'gladia' && typeof url === 'string' && url.length <= 8192 && typeof expiresAt === 'number' &&
      Number.isSafeInteger(expiresAt) && expiresAt <= Date.now() / 1000 + 65) {
    let target: URL | undefined;
    try { target = new URL(url); } catch { /* Use the generic error below. */ }
    if (target?.protocol === 'wss:' && !target.username && !target.password && !target.port && !url.includes('#') &&
      (target.hostname === 'eu.api.gladia.io' || target.hostname === 'us.api.gladia.io') &&
      target.searchParams.getAll('token').length === 1 && target.searchParams.get('token')?.trim())
      return { provider, url };
  }
  if ((provider === 'elevenlabs' || provider === 'soniox' || provider === 'mistral') &&
      typeof token === 'string' && /^\S{1,4096}$/.test(token) && typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt)) {
    const native = encodeURIComponent(model.slice(provider.length + 1));
    // Never use an arbitrary destination or query supplied alongside a browser credential.
    const expected = provider === 'elevenlabs' ? `wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=${native}`
      : provider === 'soniox' ? 'wss://stt-rt.soniox.com/transcribe-websocket'
      : `wss://api.mistral.ai/v1/audio/transcriptions/realtime?model=${native}`;
    if (url === expected && (provider !== 'mistral' || /^rt_[!#$%&'*+.^_`|~\w-]+$/.test(token)) &&
        (provider !== 'soniox' || (/^snx_temp_[!#$%&'*+.^_`|~\w-]+$/.test(token) && expiresAt <= Date.now() / 1000 + 65)) &&
        (provider !== 'elevenlabs' || expiresAt <= Date.now() / 1000 + 905))
      return { provider, url: expected, secret: token };
  }
  if ((provider === 'speechmatics' || provider === 'smallestai' || provider === 'cartesia') &&
      typeof token === 'string' && /^[!-~]{1,8192}$/.test(token) && typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt)) {
    const native = model.slice(provider.length + 1);
    const [, , mode, ink] = native.split('/');
    const expected = provider === 'speechmatics' ? `wss://${speechmaticsRegion(region)}.rt.speechmatics.com/v2${native === 'linden-1' ? '/agent' : ''}`
      : provider === 'smallestai' ? `wss://api.smallest.ai/waves/v1/stt/live?model=${native}`
        : `wss://api.cartesia.ai/stt/${mode === 'auto' ? 'turns/' : ''}websocket?cartesia_version=2026-08-14&model=${ink}`;
    if (url === expected && (provider !== 'smallestai' || /^wat_[\w.-]+$/.test(token))) return { provider, url: expected, secret: token };
  }
  throw new GatewayError('The gateway did not return a valid microphone session credential.');
}
