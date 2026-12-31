import { isSpeechCatalogModel, isRealtimeOnlySpeechModel, liveTranscriptionProvider } from '@streaik/gateway';
import type { CatalogModel, LiveTranscriptionOptions, SpeechOptions, TranscriptionConfig } from '@streaik/gateway';
import { agentModels, isModel, isObject } from './agentDefinition.ts';
import type { AgentDefinition, AgentModel } from './agentDefinition.ts';
import { canTranscribeLive } from './composerDictation.ts';

const object = (value: unknown) => isObject(value) ? value : {};
const text = (value: unknown) => typeof value === 'string' ? value.trim() || undefined : undefined;
const strings = (value: unknown) => Array.isArray(value) ? value.flatMap(item => text(item) ?? []) : undefined;

export function transcriptionVoiceOptions(model: AgentModel, saved?: TranscriptionConfig): LiveTranscriptionOptions {
  const metadata = object(model.providerMetadata);
  const provider = model.id.split('/', 1)[0];
  const config = object(metadata[provider]);
  if (provider === 'reson8') return { language: text(config.language) ?? text(saved?.language), native: { mode: 'turns', ...saved, ...config } as TranscriptionConfig };
  if (provider === 'fourhz') return { language: text(config.language_code) ?? text(saved?.language_code), native: { ...saved, ...config } as TranscriptionConfig };
  if (provider === 'duudlaga' || provider === 'voicelab') return { language: text(config.language) ?? text(saved?.language), native: { ...saved, ...config } as TranscriptionConfig };
  if (provider === 'meetwave') return { language: model.id.split('/')[2] ?? text(config.language), native: { ...saved, ...config } as TranscriptionConfig };
  if (provider === 'vatistech') return { native: { ...saved, ...config, commit: 'turn' } as TranscriptionConfig };
  const input = object(object(object(config.session).audio).input);
  const transcription = object(input.transcription);
  const language = text(transcription.language) ?? strings(transcription.languages)?.[0] ?? text(config.language);
  if (provider === 'morph') return { language, native: object(config.session) as TranscriptionConfig };
  if (provider === 'aircapsai' || provider === 'shihab') return { language, native: config as TranscriptionConfig };
  if (provider !== 'google') return { language };
  const google = object(object(config.bidiGenerateContentSetup).inputAudioTranscription ??
    object(object(config.liveConnectConstraints).config).inputAudioTranscription);
  return { language, google: { languageCodes: strings(google.languageCodes) ?? (language ? [language] : undefined),
    customVocabulary: strings(google.customVocabulary), mode: google.mode === 'SMART' ? 'SMART' : undefined } };
}

export function chatVoiceTranscription(catalog: readonly CatalogModel[], capture: Parameters<typeof canTranscribeLive>[1],
  agent: AgentDefinition | undefined, fallback?: AgentDefinition) {
  const primary = agent?.transcription;
  const configured = [...(isModel(primary) ? [primary] : []), ...agentModels(fallback)];
  // Session-final transcription is not automatic chat turn detection.
  return configured.find(model => (model.type == null || model.type === 'transcription') &&
    !['mistral', 'speechmatics', 'smallestai', 'addisai', 'giggy', 'speechall'].includes(liveTranscriptionProvider(model.id) ?? '') &&
    !model.id.startsWith('cartesia/transcription/realtime/manual/') &&
    (!model.id.startsWith('vatistech/') || model.id.startsWith('vatistech/vatis_ro_')) &&
    (!model.id.startsWith('meetwave/') || /^(en|es|pt|ru|de|fr|it)$/.test(transcriptionVoiceOptions(model).language ?? '')) &&
    model.id !== 'aircapsai/a5s-streaming-v1' &&
    catalog.some(item => item.id === model.id && canTranscribeLive(item, capture)));
}

export type ChatVoiceSpeech = { model: CatalogModel; options: SpeechOptions; rate?: number };

export function chatVoiceSpeech(catalog: readonly CatalogModel[], agent: AgentDefinition | undefined, fallback?: AgentDefinition): ChatVoiceSpeech | undefined {
  const speech = object(agent?.speech);
  const configured = speech.model;
  const find = ({ id, type }: AgentModel) => {
    if (type != null && type !== 'speech' && !(type === 'audio' && isRealtimeOnlySpeechModel(id))) return;
    return catalog.find(item => item.id === id && isSpeechCatalogModel(item));
  };
  const model = isModel(configured) ? find(configured) : undefined;
  if (model) {
    const format = object(speech.outputFormat);
    const speed = typeof speech.speed === 'number' && Number.isFinite(speech.speed) && speech.speed > 0 ? speech.speed : undefined;
    const rate = typeof format.rate === 'number' && Number.isInteger(format.rate) && format.rate >= 8000 && format.rate <= 192000 ? format.rate : undefined;
    return { model, rate, options: { voice: text(speech.voice), instructions: text(speech.instructions), language: text(speech.language),
      outputFormat: text(format.type), speed } };
  }
  if (isModel(configured) && isRealtimeOnlySpeechModel(configured.id)) return;
  for (const entry of agentModels(fallback)) {
    const available = find(entry);
    if (available) return { model: available, options: {} };
  }
}
