import { gatewayTranscriptionEndpoints, isTranscriptionEndpoint, supportsFileTranscription, transcriptionTimestampGranularities } from '@streaik/gateway';
import type { CatalogModel, GatewayTranscriptionEndpoint, GoogleLiveTranscriptionConfig, LiveTranscriptionOptions, TranscriptionConfig, TranscriptionTimestampGranularity } from '@streaik/gateway';
import { useState } from 'react';
import { transcriptionSettingsKey } from './transcriptionSplitPreferences.ts';

export type TranscriptionRouteSetting = { selected: GatewayTranscriptionEndpoint; onSelect: (route: GatewayTranscriptionEndpoint) => void };
export const transcriptionPickerModels = (catalog: readonly CatalogModel[], route: GatewayTranscriptionEndpoint) =>
  catalog.filter(model => supportsFileTranscription(route, model));
export type TranscriptionProviderPreferences = {
  providerOptions: Record<string, TranscriptionConfig>;
  timestampGranularities?: readonly TranscriptionTimestampGranularity[];
  googleLive: GoogleLiveTranscriptionConfig;
  speechmaticsRegion?: string;
  liveLanguages: Record<string, string | undefined>;
  liveOptions?: Record<string, TranscriptionConfig>;
};
export const defaultTranscriptionProviders: TranscriptionProviderPreferences = { providerOptions: {}, googleLive: {}, liveLanguages: {} };
type TranscriptionPreferences = TranscriptionProviderPreferences & { model?: string | null; skipDictateWarning?: boolean; split?: boolean; overlap?: number };

function read(key: string | undefined) {
  try { return key ? localStorage.getItem(key) : null; } catch { return null; }
}

function write(key: string | undefined, value: string) {
  if (key) try { localStorage.setItem(key, value); } catch { /* Retain the in-session value. */ }
}

export function liveTranscriptionDraft(model: string, settings: Partial<TranscriptionProviderPreferences>): TranscriptionConfig {
  const provider = model.split('/')[0];
  const saved = settings.liveOptions?.[model];
  if (saved) return saved;
  const locale = settings.liveLanguages?.[provider];
  const language = typeof locale === 'string' && locale.trim() ? locale.trim() : undefined;
  if (provider === 'google') return settings.googleLive ? { inputAudioTranscription: settings.googleLive } : {};
  if (provider === 'speechmatics') return { region: settings.speechmaticsRegion, ...(language && { transcription_config: { language } }) };
  if (!language) return {};
  if (provider === 'assemblyai') return { language_codes: [language] };
  if (provider === 'soniox' || provider === 'fishaudio') return { language_hints: [language] };
  if (provider === 'elevenlabs') return { language_code: language };
  if (provider === 'gladia') return language === 'auto' ? {} : { language_config: { languages: [language] } };
  if (provider === 'openai') return { audio: { input: { transcription: model.startsWith('openai/gpt-live-transcribe') ? { languages: [language] } : { language } } } };
  if (provider === 'morph') return { audio: { input: { transcription: { language } } } };
  return { language };
}

export function liveTranscriptionOptions(model: string, settings: Partial<TranscriptionProviderPreferences>): LiveTranscriptionOptions {
  const provider = model.split('/')[0];
  const native = liveTranscriptionDraft(model, settings);
  const string = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
  const first = (value: unknown) => Array.isArray(value) ? string(value[0]) : undefined;
  const stt = native.transcription_config as TranscriptionConfig | undefined;
  return { language: model === 'smallestai/pulse-2' ? 'en' : string(native.language ?? native.language_code ?? stt?.language)
      ?? first(native.language_codes ?? native.language_hints),
    google: native.inputAudioTranscription as GoogleLiveTranscriptionConfig | undefined,
    ...(provider === 'speechmatics' && { speechmatics: { region: string(native.region) } }), native };
}

export function dictationLiveOptions(scope: string | undefined, model: string) {
  try {
    const stored = read(scope && transcriptionSettingsKey(scope));
    if (stored) return liveTranscriptionOptions(model, JSON.parse(stored));
  }
  catch { return undefined; }
}

export function useTranscriptionRoute(scope?: string): TranscriptionRouteSetting {
  const key = scope && `streaik.transcriptions.route.v1:${scope}`;
  const load = () => {
    const value = read(key);
    return isTranscriptionEndpoint(value) ? value : gatewayTranscriptionEndpoints[0];
  };
  const [state, setState] = useState(() => ({ key, selected: load() }));
  const current = state.key === key ? state : { key, selected: load() };
  if (current !== state) setState(current);
  return { selected: current.selected, onSelect(selected) { setState({ key, selected }); write(key, selected); } };
}

export function useTranscriptionPreferences(scope?: string) {
  const key = scope && transcriptionSettingsKey(scope);
  const load = (): TranscriptionPreferences => {
    try {
      const data = JSON.parse(read(key) ?? '{}');
      const model = data.model === null || typeof data.model === 'string' ? data.model : typeof data.fileModel === 'string' ? data.fileModel : undefined;
      const provider = typeof model === 'string' ? model.split('/')[0] : 'openai';
      const language = typeof data.language === 'string' ? data.language.trim().slice(0, 35) : undefined;
      const prompt = typeof data.prompt === 'string' ? data.prompt.slice(0, 1000) : undefined;
      const legacyOptions = {
        openai: { language: provider === 'openai' ? language : undefined, prompt },
        ...(data.diarization === true || provider === 'gladia' && language ? { gladia: { diarization: data.diarization === true || undefined,
          language_config: provider === 'gladia' && language ? { languages: [language] } : undefined } } : {}),
        ...(provider === 'deepgram' && language ? { deepgram: { language } } : {}),
      };
      const savedTimestamps: unknown = data.timestampGranularities;
      return { model, providerOptions: data.providerOptions ?? legacyOptions,
        timestampGranularities: Array.isArray(savedTimestamps) ? transcriptionTimestampGranularities.filter(value => savedTimestamps.includes(value)) : undefined,
        googleLive: data.googleLive ?? (provider === 'google' && language ? { languageCodes: [language] } : {}),
        speechmaticsRegion: ['global', 'eu', 'us', 'au'].includes(data.speechmaticsRegion) ? data.speechmaticsRegion : undefined,
        liveLanguages: data.liveLanguages ?? (provider !== 'google' && language ? { [provider]: language } : {}),
        liveOptions: data.liveOptions,
        // Keep the old split values until the user preferences have persisted the migration.
        split: typeof data.split === 'boolean' ? data.split : undefined, overlap: typeof data.overlap === 'number' ? data.overlap : undefined,
        skipDictateWarning: data.skipDictateWarning === true };
    } catch { return defaultTranscriptionProviders; }
  };
  const [state, setState] = useState(() => ({ key, value: load() }));
  const current = state.key === key ? state : { key, value: load() };
  if (current !== state) setState(current);
  return [current.value, (patch: Partial<TranscriptionPreferences>) => {
    const updated = { ...current.value, ...patch };
    setState({ key, value: updated });
    write(key, JSON.stringify(updated));
  }] as const;
}
