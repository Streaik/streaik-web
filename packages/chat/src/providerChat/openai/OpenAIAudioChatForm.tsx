import { Choice, FieldGrid, Text, setOption } from '../fields';
import type { OptionsEditor } from '../fields';
import { nativeObject } from '../settings';

const voices = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar'];

export function OpenAIAudioChatForm({ value, onChange }: OptionsEditor) {
  const enabled = Array.isArray(value.modalities) && value.modalities.includes('audio');
  const audio = nativeObject(value.audio) ?? {};
  const custom = nativeObject(audio.voice);
  const voice = typeof audio.voice === 'string' ? audio.voice : custom ? 'custom' : 'alloy';
  const choices = Object.fromEntries([...new Set([...voices, ...(voice === 'custom' ? [] : [voice])])].map(name => [name, name]));
  const change = (next: typeof audio) => onChange({ ...value, audio: next });
  // Interactive chat streams; PCM16 is the only supported streaming format.
  return <FieldGrid>
    <Choice label="Output" value={enabled ? 'audio' : 'text'} choices={{ text: 'Text', audio: 'Text + Audio' }} onChange={next => {
      if (next === 'audio') onChange({ ...value, modalities: ['text', 'audio'], audio: { voice: 'alloy', format: 'pcm16' } });
      else onChange({ ...setOption(value, 'audio'), modalities: ['text'] });
    }} />
    {enabled && <>
      <Choice label="Voice" value={voice} choices={{ ...choices, custom: 'Custom voice' }} onChange={next =>
        change({ ...audio, voice: next === 'custom' ? { id: '' } : next ?? 'alloy' })} />
      <Choice label="Format" value={audio.format ?? 'pcm16'} choices={{ pcm16: 'PCM16' }} disabled onChange={() => {}} />
      {custom && <Text label="Voice ID" value={custom.id} onChange={id => change({ ...audio, voice: { ...custom, id: id?.trim() ?? '' } })} />}
    </>}
  </FieldGrid>;
}
