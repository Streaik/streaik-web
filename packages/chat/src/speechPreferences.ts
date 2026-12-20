import { gatewaySpeechEndpoints, isRealtimeOnlySpeechModel, isSpeechEndpoint, speechFormats, supportsRealtimeSpeech } from '@streaik/gateway';
import type { CatalogModel, GatewaySpeechEndpoint, SpeechOptions, SpeechProviderConfig, SpeechRequest } from '@streaik/gateway';
import { useState } from 'react';
import { isGoogleSpeechVoice, normalizeGoogleSpeech } from './googleSpeech';
import type { GoogleSingleSpeech, GoogleSpeaker } from './googleSpeech';

export type SpeechRoute = GatewaySpeechEndpoint | 'websocket';
export type SpeechRouteSetting = { selected?: SpeechRoute; onSelect: (value: SpeechRoute) => void };
export const resolveSpeechRoute = (selected?: SpeechRoute, model?: CatalogModel): SpeechRoute =>
  model?.provider === 'openai' && supportsRealtimeSpeech(model) ? 'websocket'
    : selected ?? (supportsRealtimeSpeech(model) && model?.provider !== 'fishaudio' ? 'websocket' : gatewaySpeechEndpoints[0]);
export type NativeSpeechOptions = Omit<SpeechOptions, 'language'> & Pick<SpeechRequest, 'streamFormat'>;
type Option = string | number | boolean | undefined;
type ProviderPreferences = Record<string, Option>;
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
    providers: Object.fromEntries(Object.entries(speechProviderFields).map(([provider, fields]) => {
      const values = object(object(providers)[provider]);
      const valid = fields.flatMap(({ key, ...field }): [string, Option][] => {
        const value = values[key];
        const normalized = field.kind === 'checkbox' ? typeof value === 'boolean' ? value : undefined
          : field.kind === 'choice' ? typeof value === 'string' && field.choices.includes(value) ? value : undefined
          : field.kind === 'text' ? text(value, field.maxLength)
          : number(value, field.min, field.max);
        return normalized === undefined || provider === 'evomlabs' && key === 'dit_steps' && !Number.isInteger(normalized)
          ? [] : [[key, normalized]];
      });
      return [provider, Object.fromEntries(valid)];
    })),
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
  if (model === 'google/lyria-3-clip-preview' || model === 'google/lyria-3.5' || model === 'google/lyria-4') {
    const configured = route === '/v1/audio/speech' ? settings.native : settings.general;
    return { instructions: configured.instructions, outputFormat: model !== 'google/lyria-3-clip-preview' && configured.outputFormat === 'wav' ? 'wav' : 'mp3' };
  }
  if (route === 'websocket' && model === 'palabraai/tts') {
    const { voice, language } = settings.general;
    return { voice, language };
  }
  if (route === 'websocket' && isRealtimeOnlySpeechModel(model)) {
    // HTTP preferences (including encoded formats) do not configure a Realtime session.
    const { voice, instructions, speed } = settings.general;
    return { voice, instructions, speed };
  }
  const provider = model.split('/', 1)[0];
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

  const preferences = Object.hasOwn(speechProviderFields, provider) ? settings.providers[provider] : undefined;
  if (provider === 'speko') {
    const { region, optimizeFor, workload } = preferences ?? {};
    const language = preferences?.language ?? settings.general.language;
    const intent = language !== undefined || region !== undefined || optimizeFor !== undefined ? { language, region, optimizeFor } : undefined;
    return intent || workload !== undefined ? { ...options, providerOptions: { [provider]: { workload, intent } } } : options;
  }
  if (!preferences || !Object.keys(preferences).length) return options;
  const config: SpeechProviderConfig = provider === 'elevenlabs' || provider === 'zeligate' ? { voice_settings: preferences }
    : provider === 'mayaresearch' && preferences.sample_rate ? { ...preferences, sample_rate: Number(preferences.sample_rate) } : preferences;
  return { ...options, providerOptions: { [provider]: config } };
}
