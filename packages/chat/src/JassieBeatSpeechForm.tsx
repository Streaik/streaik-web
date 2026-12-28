import { useState } from 'react';
import { Button, Input } from '@streaik/themes';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';
import { Decimal, setOption } from './providerChat/fields';
import type { OptionsEditor } from './providerChat/fields';

const parseTags = (raw: string) => raw.split(',').map(tag => tag.trim()).filter(Boolean);

export function JassieBeatSpeechForm({ value, onChange }: OptionsEditor) {
  const { t } = useAppTranslation();
  const [entry, setEntry] = useState('');
  const tags = typeof value.tags === 'string' ? parseTags(value.tags) : [];
  const changeTags = (next: string[]) => onChange(setOption({ ...value, duration: value.duration ?? 60 }, 'tags', next.length ? next.join(', ') : undefined));
  const addTags = () => {
    const additions = parseTags(entry);
    if (additions.length) changeTags([...tags, ...additions]);
    setEntry('');
  };
  return <div className="jassie-beat-fields">
    <div className="jassie-beat-tags">
      <label>{t('Tags')}<Input value={entry} onChange={event => setEntry(event.currentTarget.value)} onKeyDown={event => {
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== ',')) return;
        event.preventDefault();
        addTags();
      }} /></label>
      <Button type="button" variant="subtle" disabled={!entry.trim()} onClick={addTags}>{t('Add')}</Button>
      {tags.length > 0 && <div className="jassie-beat-chips">{tags.map((tag, index) => <Button type="button" variant="subtle" key={`${index}:${tag}`}
        aria-label={`${t('Remove')}: ${tag}`} onClick={() => changeTags(tags.filter((_, i) => i !== index))}>
        {tag}<ChatIcon name="close" />
      </Button>)}</div>}
    </div>
    <Decimal label="Duration (s)" value={value.duration ?? 60} min={1} max={240} onChange={duration => onChange(setOption(value, 'duration', duration ?? 60))} />
  </div>;
}
