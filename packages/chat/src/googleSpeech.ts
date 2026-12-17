import { record } from './toolResources.ts';

export const googleSpeechVoices = [
  'Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Autonoe',
  'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar',
  'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi', 'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat',
] as const;
export const isGoogleSpeechVoice = (voice: unknown): voice is typeof googleSpeechVoices[number] => googleSpeechVoices.some(option => option === voice);

export type GoogleSpeaker = { speaker: string; voice: string };
type SpeechMetadata = { type: 'speech_metadata'; speaker: string; style?: string };
export type Turn = { type: 'text'; text: string; annotations: [SpeechMetadata] };
export type TranscriptInput = [{ type: 'user_input'; content: Turn[] }];
const isText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

export function parseGoogleTranscript(text: string): TranscriptInput | undefined {
  if (!text.trimStart().startsWith('[')) return;
  let value: unknown;
  try { value = JSON.parse(text); } catch { return; }
  if (!Array.isArray(value) || value.length !== 1) return;
  const item = record(value[0]);
  if (item?.type !== 'user_input' || !Array.isArray(item.content) || Object.keys(item).length !== 2) return;
  const speakers = new Set<string>();
  const valid = item.content.every(value => {
    const turn = record(value);
    if (turn?.type !== 'text' || !isText(turn.text) || Object.keys(turn).length !== 3 ||
        !Array.isArray(turn.annotations) || turn.annotations.length !== 1) return false;
    const annotation = record(turn.annotations[0]);
    if (annotation?.type !== 'speech_metadata' || !isText(annotation.speaker) ||
        !Object.keys(annotation).every(key => key === 'type' || key === 'speaker' || key === 'style') ||
        ('style' in annotation && typeof annotation.style !== 'string')) return false;
    speakers.add(annotation.speaker);
    return speakers.size <= 2;
  });
  return valid ? value as TranscriptInput : undefined;
}

export const transcriptSpeakers = (turns: readonly Turn[]) => [...new Set(turns.map(turn => turn.annotations[0].speaker))];

export function googleSpeakerConfig(speakers: readonly GoogleSpeaker[]) {
  return { generation_config: { speech_config: { speakers: speakers.map(({ speaker, voice }) => ({ speaker, voice })) } } };
}

export type GoogleSingleSpeech = { voice?: string; language?: string };

export function normalizeGoogleSpeech(value: unknown): GoogleSingleSpeech {
  const options = value as GoogleSingleSpeech | undefined;
  const text = (input: unknown, limit: number) => typeof input === 'string' ? input.trim().slice(0, limit) || undefined : undefined;
  return { voice: text(options?.voice, 200), language: text(options?.language, 35) };
}

export function googleSingleSpeechConfig(options?: GoogleSingleSpeech) {
  const { voice, language } = normalizeGoogleSpeech(options);
  return voice || language ? [{ ...(voice && { voice }), ...(language && { language }) }] : undefined;
}
