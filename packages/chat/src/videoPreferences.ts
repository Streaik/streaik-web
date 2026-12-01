import type { VideoOptions, VideoProviderOptions, VideoRequest } from '@streaik/gateway';

export const maxVideoCount = 10;
export const videoResolutions = [
  { value: '854x480', label: '480p' }, { value: '960x540', label: '540p' }, { value: '1280x720', label: '720p' },
  { value: '1920x1080', label: '1080p' }, { value: '2560x1440', label: '1440p' }, { value: '3840x2160', label: '4K' },
] as const;
export const videoAspectRatios = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9'];
export const videoResolutionPattern = '[1-9][0-9]{0,4}[xX][1-9][0-9]{0,4}';
export const videoAspectRatioPattern = '[1-9][0-9]{0,3}:[1-9][0-9]{0,3}';

export type VideoPreferences = VideoOptions & { maxVideosPerCall?: number; byProvider: VideoProviderOptions };
export const defaultVideoPreferences: VideoPreferences = { byProvider: {} };
const settingsKey = (scope: string) => `streaik.videos.settings.v1:${scope}`;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const validNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const integer = (value: unknown, min: number, max: number) => validNumber(value) && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
const positive = (value: unknown) => validNumber(value) && value >= 0.001 ? value : undefined;
const matches = (value: unknown, pattern: string) => typeof value === 'string' && new RegExp(`^(?:${pattern})$`).test(value) ? value : undefined;

function normalizeVideoResolution(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const key = value.trim().toLowerCase();
  return matches(key, videoResolutionPattern) ?? (key === '2160p' ? '3840x2160' : videoResolutions.find(preset => preset.label.toLowerCase() === key)?.value);
}

export function readVideoPreferences(scope?: string): VideoPreferences {
  if (scope) try {
    const saved: unknown = JSON.parse(localStorage.getItem(settingsKey(scope)) ?? 'null');
    if (!record(saved)) return defaultVideoPreferences;
    return {
      resolution: normalizeVideoResolution(saved.resolution), aspectRatio: matches(saved.aspectRatio, videoAspectRatioPattern),
      n: integer(saved.n, 1, maxVideoCount), maxVideosPerCall: integer(saved.maxVideosPerCall, 1, maxVideoCount),
      seed: integer(saved.seed, -2147483648, 2147483647), duration: positive(saved.duration), fps: positive(saved.fps),
      generateAudio: typeof saved.generateAudio === 'boolean' ? saved.generateAudio : undefined,
      byProvider: record(saved.byProvider) ? Object.fromEntries(Object.entries(saved.byProvider).filter(([, value]) => record(value))) as VideoProviderOptions : {},
    };
  } catch { /* Unavailable or invalid settings do not prevent generation. */ }
  return defaultVideoPreferences;
}

export function writeVideoPreferences(scope: string | undefined, value: VideoPreferences) {
  if (scope) try {
    localStorage.setItem(settingsKey(scope), JSON.stringify({ ...value, resolution: normalizeVideoResolution(value.resolution) }));
  } catch { /* Keep the current in-memory preferences. */ }
}

export function videoOptionsForModel(provider: string, { maxVideosPerCall: _, byProvider, resolution, ...options }: VideoPreferences): VideoOptions & Pick<VideoRequest, 'providerOptions'> {
  const selected = Object.hasOwn(byProvider, provider) ? byProvider[provider] : undefined;
  const size = normalizeVideoResolution(resolution);
  return { ...options, ...(size && { resolution: size }), ...(selected && Object.keys(selected).length > 0 && { providerOptions: { [provider]: selected } }) };
}

export function videoBatchSizes(count?: number, cap?: number): (number | undefined)[] {
  const total = integer(count, 1, maxVideoCount);
  if (total === undefined) return [undefined];
  const size = integer(cap, 1, maxVideoCount) ?? total;
  return Array.from({ length: Math.ceil(total / size) }, (_, index) => Math.min(size, total - index * size));
}
