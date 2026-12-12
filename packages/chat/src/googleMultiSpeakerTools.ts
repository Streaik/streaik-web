import type { EditableFileLibrary, UploadedFile } from './fileLibrary.ts';
import { googleSpeakerConfig, googleSpeechVoices, isGoogleSpeechVoice, parseGoogleTranscript, transcriptSpeakers } from './googleSpeech.ts';
import type { TranscriptInput, Turn } from './googleSpeech.ts';
import { define, string } from './localToolSpec.ts';
import type { LocalToolSpec, Property } from './localToolSpec.ts';
import { filename } from './toolResources.ts';

const maxBytes = 112 * 1024; // The full input must fit in a browser tool result.

async function readInput(file: UploadedFile): Promise<TranscriptInput | undefined> {
  if (!/\.json$/i.test(file.name) || file.blob.size > maxBytes) return;
  return parseGoogleTranscript(await file.blob.text());
}

async function requireInput(file: UploadedFile) {
  const input = await readInput(file);
  if (!input) throw new Error('This file is not an editable Gemini multi-speaker input or is too large.');
  return input;
}

function encode(content: Turn[]) {
  if (new Set(content.map(turn => turn.annotations[0].speaker)).size > 2) throw new Error('A transcript can use at most two speaker names.');
  const input: TranscriptInput = [{ type: 'user_input', content }];
  const blob = new Blob([JSON.stringify(input, null, 2), '\n'], { type: 'application/json' });
  if (blob.size > maxBytes) throw new Error('This transcript is too large. Split it into multiple files.');
  return blob;
}

const fileInfo = ({ id, name }: UploadedFile, content: readonly Turn[]) => ({ fileId: id, fileName: name,
  turnCount: content.length, speakers: transcriptSpeakers(content) });

function transcriptTool(name: string, description: string, properties: Record<string, Property>, required: string[],
  run: (input: Record<string, unknown>, files: EditableFileLibrary, signal?: AbortSignal) => ReturnType<LocalToolSpec['run']>) {
  return define(`local_google_multi_speaker_${name}`, description, properties, required, (input, { transcriptFiles, signal }) => {
    if (!transcriptFiles) throw new Error('The browser file library is unavailable.');
    signal?.throwIfAborted();
    return run(input, transcriptFiles, signal);
  });
}

const fileId = string('Exact transcript file ID returned by list or create.');
const speaker = string('Speaker name to use in the speech annotation.', { maxLength: 128 });
const style = string('Optional delivery style, e.g. calm or cheerful. Empty text removes it.', { minLength: 0 });
const text = string('Verbatim text of this turn, optionally including inline vocal tags.', { maxLength: 16 * 1024 });
const position: Property = { type: 'integer', minimum: 1, description: 'One-based turn position in the read result.' };
const renderVoice = (order: string): Property => ({ type: 'string', enum: [...googleSpeechVoices],
  description: `Google voice for the ${order} speaker in the read or list result.` });
const speechModels = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview', 'gemini-2.5-pro-preview-tts'];

function newTurn({ speaker, text, style }: Record<string, unknown>): Turn {
  return { type: 'text', text: text as string, annotations: [{ type: 'speech_metadata', speaker: (speaker as string).trim(),
    ...(typeof style === 'string' && style.trim() && { style: style.trim() }) }] };
}

function editTool(name: string, description: string, properties: Record<string, Property>, required: string[],
  change: (content: Turn[], args: Record<string, unknown>) => void) {
  return transcriptTool(name, description, { fileId, ...properties }, ['fileId', ...required], async (input, files, signal) => {
    let content!: Turn[];
    const row = await files.edit(input.fileId as string, async file => {
      const [value] = await requireInput(file);
      content = value.content;
      change(content, input);
      return encode(content);
    }, signal);
    return fileInfo(row, content);
  });
}

function indexAt(content: Turn[], position: unknown, insert = false) {
  const index = (position as number) - 1;
  if (index >= content.length + Number(insert)) throw new Error('Turn position is out of range.');
  return index;
}

export const googleMultiSpeakerTools = [
  transcriptTool('create', 'Create an empty Gemini Interactions multi-speaker input JSON file in the browser Files library. Use append_turn to add dialogue.',
    { fileName: string('Name of the new transcript file; .json is added if omitted.', { maxLength: 160 }) }, ['fileName'], async ({ fileName }, files) => {
      const name = filename(fileName);
      if (!name || name === '.' || name === '..') throw new Error('Choose a valid file name.');
      const blob = encode([]);
      const file = await files.create(new File([blob], /\.json$/i.test(name) ? name : `${name}.json`, { type: blob.type }));
      return fileInfo(file, []);
    }),
  transcriptTool('list', 'List editable Gemini multi-speaker input files in the current browser profile.', {}, [], async (_input, files, signal) => {
    const transcripts = [];
    for (const file of await files.list()) {
      signal?.throwIfAborted();
      const input = await readInput(file);
      if (input) transcripts.push(fileInfo(file, input[0].content));
    }
    return { transcripts };
  }),
  transcriptTool('read', 'Read the exact Gemini Interactions input and speaker names in a local transcript. Turn positions start at 1.', { fileId }, ['fileId'],
    async ({ fileId }, files) => {
      const row = await files.read(fileId as string);
      if (!row) throw new Error('Local library file not found.');
      const input = await requireInput(row);
      return { ...fileInfo(row, input[0].content), input };
    }),
  define('local_google_multi_speaker_synthesize', 'Turn an existing two-speaker transcript from the browser Files library into playable speech via the gateway. Assign voices in the order listed by read or list. Saves the WAV clip in My speech.', {
    fileId, firstVoice: renderVoice('first'), secondVoice: renderVoice('second'),
  }, ['fileId', 'firstVoice', 'secondVoice'], async ({ fileId, firstVoice, secondVoice }, { transcriptFiles, transcriptSpeech, signal }) => {
    if (!transcriptFiles || !transcriptSpeech) throw new Error('The gateway and a speech library are required to synthesize this transcript.');
    if (!isGoogleSpeechVoice(firstVoice) || !isGoogleSpeechVoice(secondVoice)) throw new Error('Choose two Google prebuilt voices.');
    const file = await transcriptFiles.read(fileId as string);
    if (!file) throw new Error('Local library file not found.');
    const input = await requireInput(file);
    const [first, second] = transcriptSpeakers(input[0].content);
    if (!first || !second) throw new Error('Add turns for two speakers before synthesizing the transcript.');
    const model = speechModels.map(id => `google/${id}`).find(id => transcriptSpeech.catalog.some(model => model.id === id && model.type === 'speech'));
    if (!model) throw new Error('No supported Gemini speech model is available through the gateway.');
    const speakers = [{ speaker: first, voice: firstVoice }, { speaker: second, voice: secondVoice }];
    signal?.throwIfAborted();
    const { warnings, ...result } = await transcriptSpeech.generate('/api/speech', { model, text: JSON.stringify(input), outputFormat: 'wav',
      providerOptions: { google: googleSpeakerConfig(speakers) } }, signal);
    signal?.throwIfAborted();
    const clipId = crypto.randomUUID();
    const title = file.name.replace(/\.json$/i, '') || 'Google dialogue';
    await transcriptSpeech.library.save({ ...result, id: clipId, title, text: input[0].content.map(turn => turn.text).join('\n') });
    return { clipId, title, model: result.model, format: result.format, speakers, warnings, savedIn: 'My speech' };
  }),
  editTool('append_turn', 'Append one speaker turn to the end of a transcript.', { speaker, text, style }, ['speaker', 'text'],
    (content, args) => { content.push(newTurn(args)); }),
  editTool('insert_turn', 'Insert a turn before the given position (use 1 to insert at the beginning).', { position, speaker, text, style }, ['position', 'speaker', 'text'],
    (content, args) => { content.splice(indexAt(content, args.position, true), 0, newTurn(args)); }),
  editTool('update_turn', 'Edit the text, speaker, or optional delivery style of one turn, leaving omitted fields unchanged.', { position, speaker, text, style }, ['position'],
    (content, args) => {
      const index = indexAt(content, args.position);
      const old = content[index];
      const annotation = { ...old.annotations[0] };
      if (typeof args.speaker === 'string') annotation.speaker = args.speaker.trim();
      if (typeof args.style === 'string') {
        const style = args.style.trim();
        if (style) annotation.style = style;
        else delete annotation.style;
      }
      content[index] = { ...old, text: typeof args.text === 'string' ? args.text : old.text, annotations: [annotation] };
    }),
  editTool('delete_turn', 'Delete one turn from the transcript.', { position }, ['position'],
    (content, args) => { content.splice(indexAt(content, args.position), 1); }),
  editTool('rename_speaker', 'Change a speaker name in all turns by that speaker, without changing their text or style.', {
    speaker, newSpeaker: string('New speaker name.', { maxLength: 128 }),
  }, ['speaker', 'newSpeaker'], (content, args) => {
    const matches = content.filter(turn => turn.annotations[0].speaker === args.speaker);
    if (!matches.length) throw new Error('Speaker not found in this transcript.');
    for (const turn of matches) turn.annotations[0].speaker = (args.newSpeaker as string).trim();
  }),
];
