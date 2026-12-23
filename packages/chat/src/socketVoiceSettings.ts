import type { SocketVoiceProvider } from '@streaik/gateway';
import type { VoiceHistoryItem } from './realtimeSettings';
import type { ReasoningLevel } from './chatPreferences';
import { normalizeGoogleSpeech } from './googleSpeech';
import type { GoogleSingleSpeech } from './googleSpeech';

export const googleVoices = ['Achernar', 'Aoede', 'Charon', 'Fenrir', 'Kore', 'Leda', 'Orus', 'Puck', 'Zephyr'] as const;
export const spacexsiVoices = ['eve', 'ara', 'rex', 'sal', 'leo'] as const;
export const spacexsiPcmRates = [8000, 16000, 22050, 24000, 32000, 44100, 48000] as const;
export type VoiceFormat = { type: 'audio/pcm'; rate: number } | { type: 'audio/pcma' | 'audio/pcmu' };
export type GoogleVoiceSettings = {
  speech?: GoogleSingleSpeech;
  uses?: number; expireTime?: string; newSessionExpireTime?: string;
  bidiGenerateContentSetup?: {
    generationConfig?: { speechConfig?: { voiceConfig: { prebuiltVoiceConfig: { voiceName: typeof googleVoices[number] } } } };
    inputAudioTranscription?: Record<string, never>; outputAudioTranscription?: Record<string, never>;
    realtimeInputConfig?: { automaticActivityDetection?: { disabled?: boolean; prefixPaddingMs?: number; silenceDurationMs?: number } };
    contextWindowCompression?: { triggerTokens?: number; slidingWindow: { targetTokens?: number } };
    tools?: { googleSearch: Record<string, never> }[];
  };
};
export type SpaceXSIVoiceSettings = {
  expires_after?: { seconds: number };
  session?: {
    voice?: typeof spacexsiVoices[number]; instructions?: string;
    turn_detection?: { type: 'server_vad'; idle_timeout_ms?: number } | null;
    audio?: { input?: { format?: VoiceFormat }; output?: { format?: VoiceFormat } };
  };
};

export const defaultGoogleVoiceSetup: NonNullable<GoogleVoiceSettings['bidiGenerateContentSetup']> = { inputAudioTranscription: {}, outputAudioTranscription: {} };
const pcm24 = { type: 'audio/pcm', rate: 24000 } as const;
const pcm16 = { type: 'audio/pcm', rate: 16000 } as const;
const obj = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const choice = <T>(value: unknown, values: readonly T[]) => values.includes(value as T) ? value as T : undefined;
const number = (value: unknown, min: number, max: number, integer = true) => typeof value === 'number' && Number.isFinite(value) &&
  value >= min && value <= max && (!integer || Number.isInteger(value)) ? value : undefined;
const optionalDate = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 64) : undefined;

export function normalizeGoogleVoice(value: unknown): GoogleVoiceSettings {
  const v = obj(value), setup = obj(v.bidiGenerateContentSetup);
  const realtime = obj(setup.realtimeInputConfig), vad = obj(realtime.automaticActivityDetection), compression = obj(setup.contextWindowCompression);
  return {
    ...v,
    uses: number(v.uses, 1, 100), expireTime: optionalDate(v.expireTime), newSessionExpireTime: optionalDate(v.newSessionExpireTime),
    ...(v.speech != null && { speech: normalizeGoogleSpeech(v.speech) }),
    ...(v.bidiGenerateContentSetup != null && { bidiGenerateContentSetup: {
      ...setup,
      ...(Object.keys(vad).length && { realtimeInputConfig: { ...realtime, automaticActivityDetection: { ...vad,
        prefixPaddingMs: number(vad.prefixPaddingMs, 0, 10000), silenceDurationMs: number(vad.silenceDurationMs, 0, 10000) } } }),
      ...(setup.contextWindowCompression != null && { contextWindowCompression: { ...compression, triggerTokens: number(compression.triggerTokens, 1, 2_000_000),
        slidingWindow: { ...obj(compression.slidingWindow), targetTokens: number(obj(compression.slidingWindow).targetTokens, 1, 2_000_000) } } }),
    } as GoogleVoiceSettings['bidiGenerateContentSetup'] }),
  };
}

export const gemini4Live = 'google/gemini-4-live';

export function googleLiveSpeech(settings: GoogleVoiceSettings) {
  return settings.speech ?? { voice: settings.bidiGenerateContentSetup?.generationConfig?.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName };
}

function format(value: unknown): VoiceFormat | undefined {
  const f = obj(value);
  if (f.type === 'audio/pcm') return { ...f, type: f.type, rate: choice(f.rate, spacexsiPcmRates) ?? 24000 };
  if (f.type === 'audio/pcma' || f.type === 'audio/pcmu') return { ...f, type: f.type };
}

export function normalizeSpaceXSIVoice(value: unknown): SpaceXSIVoiceSettings {
  const v = obj(value), s = obj(v.session), a = obj(s.audio), t = obj(s.turn_detection);
  const ttl = number(obj(v.expires_after).seconds, 1, 3600);
  return { ...v, expires_after: ttl ? { ...obj(v.expires_after), seconds: ttl } : undefined, session: {
    ...s,
    voice: choice(s.voice, spacexsiVoices), instructions: typeof s.instructions === 'string' && s.instructions.trim() ? s.instructions.slice(0, 16000) : undefined,
    turn_detection: s.turn_detection === null ? null : t.type === 'server_vad' ? { ...t, type: 'server_vad',
      idle_timeout_ms: number(t.idle_timeout_ms, 1, 600000) } : undefined,
    audio: { ...a, input: { ...obj(a.input), format: format(obj(a.input).format) }, output: { ...obj(a.output), format: format(obj(a.output).format) } },
  } };
}

type FunctionTool = { type: string; name: string; description?: string; parameters: object };
export type SocketVoiceSetup = { provider: SocketVoiceProvider; tokenOptions: object; session: object; input: VoiceFormat;
  output: VoiceFormat; manual: boolean; history: readonly VoiceHistoryItem[]; initialHistory?: boolean; textOnly?: boolean; toolNames: ReadonlySet<string> };

export function socketVoiceSetup(provider: SocketVoiceProvider, model: string, settings: { google?: GoogleVoiceSettings; spacexsi?: SpaceXSIVoiceSettings } | undefined,
  history: readonly VoiceHistoryItem[], instructions: string | undefined, tools: readonly FunctionTool[], allowBuiltIns: boolean, reasoning?: ReasoningLevel): SocketVoiceSetup {
  const common = { provider, history, toolNames: new Set(tools.map(tool => tool.name)) };
  if (provider === 'google') {
    if (model === roboticsModel) {
      const session = { model: `models/${model.slice('google/'.length)}`, generationConfig: { responseModalities: ['TEXT'] },
        inputAudioTranscription: {}, systemInstruction: instructions ? { parts: [{ text: instructions }] } : undefined };
      return { ...common, toolNames: new Set<string>(), tokenOptions: { uses: 1, bidiGenerateContentSetup: session }, session,
        input: pcm16, output: pcm24, textOnly: true, manual: false };
    }
    const config = normalizeGoogleVoice(settings?.google);
    const setup = config.bidiGenerateContentSetup ?? defaultGoogleVoiceSetup;
    const builtIns = Array.isArray(setup.tools) ? setup.tools.filter(tool => Object.hasOwn(obj(tool), 'googleSearch')) : [];
    const nativeTools = [...(allowBuiltIns ? builtIns : []), ...(tools.length ? [{ functionDeclarations:
      tools.map(({ name, description, parameters }) => ({ name, description, parametersJsonSchema: parameters })) }] : [])];
    const initialHistory = history.length > 0 && /^google\/gemini-3\.1-flash-live(?:-|$)/.test(model);
    const { voice, language } = googleLiveSpeech(config);
    const { speechConfig, ...generation } = setup.generationConfig ?? {};
    const generationConfig = model === gemini4Live ? {
      ...generation,
      ...(voice || language ? { speechConfig: { ...speechConfig, ...(voice && { voiceConfig: { voice } }), ...(language && { languageCode: language }) } } : {}),
      ...(reasoning && reasoning !== 'none' ? { thinkingConfig: { thinkingLevel: reasoning.toUpperCase() } } : {}),
    } : setup.generationConfig;
    const session = { ...setup, model: `models/${model.slice('google/'.length)}`,
      generationConfig: { ...generationConfig, responseModalities: ['AUDIO'] },
      ...(initialHistory && { historyConfig: { initialHistoryInClientContent: true } }),
      systemInstruction: instructions ? { parts: [{ text: instructions }] } : undefined, tools: nativeTools.length ? nativeTools : undefined };
    // Shared editor preference: its native representation is already in the setup.
    const { speech: _speech, ...tokenOptions } = config;
    // The constrained connection receives the same native setup that was locked into the token.
    return { ...common, tokenOptions: { ...tokenOptions, bidiGenerateContentSetup: session }, session, input: pcm16, output: pcm24, initialHistory,
      manual: setup.realtimeInputConfig?.automaticActivityDetection?.disabled === true };
  }
  const { session: s, ...tokenOptions } = normalizeSpaceXSIVoice(settings?.spacexsi);
  const input = s?.audio?.input?.format ?? pcm24, output = s?.audio?.output?.format ?? pcm24;
  return { ...common, tokenOptions, input, output, manual: s?.turn_detection === null,
    session: { ...s, voice: s?.voice, instructions: [instructions, s?.instructions].filter(Boolean).join('\n\n') || undefined,
      turn_detection: s?.turn_detection === undefined ? { type: 'server_vad' } : s.turn_detection,
      audio: { ...s?.audio, input: { ...s?.audio?.input, format: input, transcription: { model: 'grok-transcribe' } }, output: { ...s?.audio?.output, format: output } },
      tools: tools.length ? tools : undefined } };
}
import { roboticsModel } from '@streaik/gateway';
