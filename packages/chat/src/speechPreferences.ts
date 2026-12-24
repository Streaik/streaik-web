import { gatewaySpeechEndpoints, isRealtimeOnlySpeechModel, isSpeechEndpoint, speechFormats, supportsRealtimeSpeech } from '@streaik/gateway';
import type { CatalogModel, GatewaySpeechEndpoint, SpeechOptions, SpeechProviderConfig, SpeechRequest } from '@streaik/gateway';
import { useState } from 'react';
import { isGoogleSpeechVoice, normalizeGoogleSpeech } from './googleSpeech';
import type { GoogleSingleSpeech, GoogleSpeaker } from './googleSpeech';

export type SpeechRoute = GatewaySpeechEndpoint | 'websocket';
export type SpeechRouteSetting = { selected?: SpeechRoute; onSelect: (value: SpeechRoute) => void };
export const resolveSpeechRoute = (selected?: SpeechRoute, model?: CatalogModel): SpeechRoute =>
  model?.provider === 'openai' && supportsRealtimeSpeech(model) ? 'websocket'
    : model?.provider === 'raya' ? selected && selected !== 'websocket' ? selected : '/api/speech/stream'
    : selected ?? (supportsRealtimeSpeech(model) && model?.provider !== 'fishaudio' ? 'websocket' : gatewaySpeechEndpoints[0]);
export type NativeSpeechOptions = Omit<SpeechOptions, 'language'> & Pick<SpeechRequest, 'streamFormat'>;
type ProviderPreferences = SpeechProviderConfig;
export type SpeechPreferences = {
  general: SpeechOptions; native: NativeSpeechOptions;
  providers: Record<string, ProviderPreferences>;
  googleSpeech?: GoogleSingleSpeech;
  googleSpeakers?: GoogleSpeaker[];
};
export const defaultSpeechPreferences: SpeechPreferences = { general: {}, native: {}, providers: {} };

type ProviderField = { key: string; label: string } & (
  { kind: 'number'; min: number; max: number; step: number } | { kind: 'checkbox' } | { kind: 'choice'; choices: readonly string[] }
  | { kind: 'text'; maxLength: number }
);
export const speechProviderFields: Readonly<Record<string, readonly ProviderField[]>> = {
  speko: [
    { key: 'language', label: 'Language', kind: 'text', maxLength: 35 },
    { key: 'region', label: 'Region', kind: 'choice', choices: ['global', 'us-east4', 'europe-west3', 'asia-southeast1'] },
    { key: 'optimizeFor', label: 'Optimize', kind: 'choice', choices: ['balanced', 'accuracy', 'latency', 'cost'] },
    { key: 'workload', label: 'Workload', kind: 'choice', choices: ['conversation', 'transcription', 'narration'] },
  ],
  deepgram: [
    { key: 'sample_rate', label: 'Sample rate', kind: 'number', min: 8000, max: 48000, step: 1 },
    { key: 'bit_rate', label: 'Bit rate', kind: 'number', min: 8000, max: 320000, step: 1 },
    { key: 'mip_opt_out', label: 'Opt out of model improvement', kind: 'checkbox' },
  ],
  elevenlabs: [
    { key: 'stability', label: 'Stability', kind: 'number', min: 0, max: 1, step: 0.01 },
    { key: 'similarity_boost', label: 'Similarity boost', kind: 'number', min: 0, max: 1, step: 0.01 },
    { key: 'style', label: 'Style', kind: 'number', min: 0, max: 1, step: 0.01 },
    { key: 'use_speaker_boost', label: 'Speaker boost', kind: 'checkbox' },
  ],
  evomlabs: [
    { key: 'cfg_value', label: 'CFG value', kind: 'number', min: 0, max: 4, step: 0.1 },
    { key: 'dit_steps', label: 'DIT steps', kind: 'number', min: 0, max: 64, step: 1 },
  ],
  zeligate: [
    { key: 'stability', label: 'Stability', kind: 'number', min: 0, max: 1, step: 0.01 },
    { key: 'style', label: 'Style', kind: 'number', min: 0, max: 1, step: 0.01 },
  ],
  khayaai: [
    { key: 'stream', label: 'Stream', kind: 'checkbox' },
  ],
  navana: [
    { key: 'lang', label: 'Language', kind: 'choice', choices: ['bn', 'en', 'gu', 'hi', 'kn', 'ml', 'mr', 'or', 'ta', 'te'] },
    { key: 'output_format', label: 'Encoding', kind: 'choice', choices: ['8000:pcm16', '16000:pcm16', '24000:pcm16', '8000:float32', '16000:float32', '24000:float32'] },
    { key: 'num_step', label: 'Steps', kind: 'number', min: 1, max: 100, step: 1 },
    { key: 'romanized', label: 'Romanized', kind: 'checkbox' },
  ],
  mayaresearch: [
    { key: 'language', label: 'Language', kind: 'choice', choices: ['hi', 'te', 'bn', 'gu', 'kn', 'ml', 'mr', 'or', 'pa', 'ta', 'en'] },
    { key: 'sample_rate', label: 'Sample rate', kind: 'choice', choices: ['8000', '16000', '24000'] },
    { key: 'encoding', label: 'Encoding', kind: 'choice', choices: ['pcm_s16le', 'mulaw'] },
  ],
};

function read(key?: string) {
  try { return key ? localStorage.getItem(key) : null; } catch { return null; }
}
function write(key: string | undefined, value: string) {
  if (key) try { localStorage.setItem(key, value); } catch { /* Retain the in-session value. */ }
}

export function useSpeechRoute(scope?: string): SpeechRouteSetting {
  const key = scope && `streaik.speech.route.v1:${scope}`;
  function load(): { key?: string; selected?: SpeechRoute } {
    const value = read(key);
    return { key, selected: value === 'websocket' || isSpeechEndpoint(value) ? value : undefined };
  }
  const [state, setState] = useState(load);
  const current = state.key === key ? state : load();
  if (current !== state) setState(current);
  return { selected: current.selected, onSelect(selected) { setState({ key, selected }); write(key, selected); } };
}

const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const speechFieldContainer = (provider: string) => provider === 'elevenlabs' || provider === 'zeligate' ? 'voice_settings' : undefined;

// Read the old flat preferences once into the provider's JSON shape. Do not reconstruct
// native documents from the controls: unknown settings and explicit nulls remain intact.
function nativeSpeechPreferences(provider: string, value: ProviderPreferences): ProviderPreferences {
  const container = speechFieldContainer(provider);
  const keys = container ? speechProviderFields[provider].map(field => field.key) : provider === 'speko' ? ['language', 'region', 'optimizeFor'] : [];
  const branch = container ?? 'intent';
  const options = { ...value };
  if (keys.length && (options[branch] === undefined || options[branch] !== null && typeof options[branch] === 'object' && !Array.isArray(options[branch]))) {
    const nested = { ...options[branch] as ProviderPreferences | undefined };
    for (const key of keys) if (Object.hasOwn(options, key) && !Object.hasOwn(nested, key)) {
      nested[key] = options[key];
      delete options[key];
    }
    if (Object.keys(nested).length) options[branch] = nested;
  }
  if (provider === 'mayaresearch' && typeof options.sample_rate === 'string' && /^(8000|16000|24000)$/.test(options.sample_rate))
    options.sample_rate = Number(options.sample_rate);
  return options;
}
const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) || undefined : undefined;
const number = (value: unknown, min: number, max: number) => typeof value === 'number' && value >= min && value <= max ? value : undefined;
function speechOptions(raw: unknown, min: number, max: number): SpeechOptions {
  const { voice, instructions, speed, language, outputFormat } = object(raw);
  return { voice: text(voice, 200), instructions: text(instructions, 4096), language: text(language, 35), speed: number(speed, min, max),
    outputFormat: speechFormats.find(value => value === outputFormat) };
}

export function normalizeSpeechPreferences(raw: unknown): SpeechPreferences {
  const { general, native, providers, googleSpeech, googleSpeakers } = object(raw);
  const { streamFormat } = object(native);
  const nativeSettings = speechOptions(native, 0.25, 4);
  delete nativeSettings.language;
  return {
    general: speechOptions(general, 0.5, 2),
    native: { ...nativeSettings, streamFormat: streamFormat === 'audio' || streamFormat === 'sse' ? streamFormat : undefined },
    ...(googleSpeech != null && { googleSpeech: normalizeGoogleSpeech(googleSpeech) }),
    googleSpeakers: Array.isArray(googleSpeakers) ? googleSpeakers.slice(0, 2).flatMap(row => {
      const { speaker, voice } = object(row);
      const name = text(speaker, 128);
      return name && isGoogleSpeechVoice(voice) ? [{ speaker: name, voice }] : [];
    }) : [],
    providers: Object.fromEntries(Object.entries(object(providers)).flatMap(([provider, value]) => value && typeof value === 'object' && !Array.isArray(value)
      ? [[provider, nativeSpeechPreferences(provider, value as ProviderPreferences)]] : [])),
  };
}

const settingsKey = (scope?: string) => scope && `streaik.speech.settings.v1:${scope}`;
export function readSpeechPreferences(scope?: string) {
  try { return normalizeSpeechPreferences(JSON.parse(read(settingsKey(scope)) ?? '{}')); }
  catch { return defaultSpeechPreferences; }
}
export function writeSpeechPreferences(scope: string | undefined, value: SpeechPreferences) {
  write(settingsKey(scope), JSON.stringify(value));
}

export function speechOptionsForModel(route: SpeechRoute, model: string, settings: SpeechPreferences): Omit<SpeechRequest, 'model' | 'text'> {
  const provider = model.split('/', 1)[0];
  const preferences = Object.hasOwn(settings.providers, provider) ? nativeSpeechPreferences(provider, settings.providers[provider]) : undefined;
  if (preferences && provider === 'readaloudai' && !(route === 'websocket' && /^readaloudai\/live(?:\/|$)/.test(model))) {
    delete preferences.format;
    delete preferences.first_chunk_split;
  }
  const providerOptions = preferences && Object.keys(preferences).length ? { [provider]: preferences } : undefined;
  if (model === 'google/lyria-3-clip-preview' || model === 'google/lyria-3.5' || model === 'google/lyria-4') {
    const configured = route === '/v1/audio/speech' ? settings.native : settings.general;
    return { instructions: configured.instructions, outputFormat: model !== 'google/lyria-3-clip-preview' && configured.outputFormat === 'wav' ? 'wav' : 'mp3' };
  }
  if (route === 'websocket' && model === 'palabraai/tts') {
    const { voice, language } = settings.general;
    return { voice, language, ...(providerOptions && { providerOptions }) };
  }
  if (route === 'websocket' && isRealtimeOnlySpeechModel(model)) {
    // HTTP preferences (including encoded formats) do not configure a Realtime session.
    const { voice, instructions, speed } = settings.general;
    return { voice, instructions, speed, ...(providerOptions && { providerOptions }) };
  }
  const native = route === '/v1/audio/speech';
  const options: NativeSpeechOptions & { language?: string } = native ? { ...settings.native } : { ...settings.general };
  if (provider === 'openai' && !native) {
    const { voice, speed, instructions, outputFormat } = settings.native;
    options.voice = voice ?? options.voice;
    options.speed = speed ?? options.speed;
    options.instructions = instructions ?? options.instructions;
    options.outputFormat = outputFormat ?? options.outputFormat;
  }
  if (provider === 'openai') options.voice ??= 'alloy';
  // Gemini returns raw PCM by default; request a playable container when no format was chosen.
  if (provider === 'google') options.outputFormat ??= 'wav';
  if (provider === 'raya' && route === '/api/speech/stream') options.outputFormat ??= 'pcm';

  if (provider === 'speko') {
    const intent = preferences?.intent;
    if (settings.general.language !== undefined && (intent === undefined || intent !== null && typeof intent === 'object' && !Array.isArray(intent)) &&
        !Object.hasOwn(intent ?? {}, 'language'))
      return { ...options, providerOptions: { [provider]: { ...preferences, intent: { ...intent, language: settings.general.language } } } };
  }
  if (!preferences || !Object.keys(preferences).length) return options;
  return { ...options, providerOptions: { [provider]: preferences } };
}
