import { Button } from '@streaik/themes';
import { useAppTranslation } from '../../i18n';
import { Card, Choice, FieldGrid, Integer, JsonField, setOption, Text, Toggle } from '../fields';
import type { OptionsEditor } from '../fields';
import { nativeObject } from '../settings';
import type { NativeOptions, NativeValue } from '../settings';
import { googleResponseFormats, inlineGoogleFormat, withGoogleResponseFormats } from './options';

const types = { text: 'Text', image: 'Image', video: 'Video', audio: 'Audio' } as const;
const imageRatios = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:8', '8:1', '1:4', '4:1'];
const audioTypes = ['audio/mp3', 'audio/ogg_opus', 'audio/l16', 'audio/wav', 'audio/alaw', 'audio/mulaw'];

function FormatFields({ format, onChange }: { format: NativeOptions; onChange: (next: NativeOptions) => void }) {
  const set = (key: string) => (next?: NativeValue) => onChange(setOption(format, key, next));
  if (format.type === 'text') return <>
    <Choice label="Text format" choices={{ 'text/plain': 'Plain text', 'application/json': 'JSON' }} value={format.mime_type}
      onChange={mime => {
        const next = setOption(format, 'mime_type', mime);
        onChange(mime === 'application/json' ? next : setOption(next, 'schema'));
      }} />
    {format.mime_type === 'application/json' && <JsonField label="JSON schema" shape="object" value={format.schema} onChange={set('schema')} />}
  </>;
  if (format.type === 'image') return <FieldGrid>
    <Choice label="Image MIME type" choices={format.background === 'transparent' ? ['image/png'] : ['image/jpeg', 'image/png']}
      value={format.mime_type} onChange={set('mime_type')} />
    <Choice label="Aspect ratio" choices={imageRatios} value={format.aspect_ratio} onChange={set('aspect_ratio')} />
    <Choice label="Image size" choices={['512', '1K', '2K', '4K', '8K']} value={format.image_size} onChange={set('image_size')} />
    <Choice label="Background" choices={format.mime_type === 'image/jpeg' ? { auto: 'Automatic', opaque: 'Opaque' }
      : ['auto', 'transparent', 'opaque']} value={format.background} onChange={set('background')} />
  </FieldGrid>;
  if (format.type === 'video') return <FieldGrid>
    <Choice label="Aspect ratio" choices={['16:9', '9:16']} value={format.aspect_ratio} onChange={set('aspect_ratio')} />
    <Text label="Duration" value={format.duration} onChange={set('duration')} />
    <Choice label="Resolution" choices={['360p', '720p', '1080p', '4k']} value={format.resolution} onChange={set('resolution')} />
  </FieldGrid>;
  if (format.type === 'audio') return <FieldGrid>
    <Choice label="Audio MIME type" choices={audioTypes} value={format.mime_type} onChange={mime => {
      const next = setOption(format, 'mime_type', mime);
      onChange(!mime || mime === 'audio/mp3' || mime === 'audio/ogg_opus' ? next : setOption(next, 'bit_rate'));
    }} />
    <Integer label="Sample rate (Hz)" min={1} value={format.sample_rate} onChange={set('sample_rate')} />
    {(format.mime_type === 'audio/mp3' || format.mime_type === 'audio/ogg_opus') &&
      <Integer label="Bitrate (bps)" min={1} value={format.bit_rate} onChange={set('bit_rate')} />}
  </FieldGrid>;
  return null;
}

export function GoogleResponseFormatCard({ value, onChange }: OptionsEditor) {
  const { t } = useAppTranslation();
  const formats = googleResponseFormats(value.response_format);
  const write = (next: readonly NativeValue[]) => onChange(withGoogleResponseFormats(value, next));
  return <Card title="Response format">
    <FieldGrid>
      {Object.entries(types).map(([type, label]) => <Toggle key={type} label={label}
        checked={formats.some(item => nativeObject(item)?.type === type)}
        onChange={on => write(on ? [...formats, inlineGoogleFormat({ type })] : formats.filter(item => nativeObject(item)?.type !== type))} />)}
    </FieldGrid>
    {formats.map((item, index) => {
      const format = nativeObject(item);
      const type = typeof format?.type === 'string' ? format.type : '';
      const known = Object.hasOwn(types, type);
      const label = known ? t(types[type as keyof typeof types]) : type || t('Unknown format');
      const needsRemove = !known || formats.some((entry, i) => i !== index && nativeObject(entry)?.type === type);
      return <fieldset key={`${type}-${formats.slice(0, index).filter(previous => nativeObject(previous)?.type === format?.type).length}`}>
        <legend>{label}</legend>
        {format && <FormatFields format={format} onChange={next => write(formats.map((entry, i) => i === index ? inlineGoogleFormat(next) : entry))} />}
        {needsRemove && <Button aria-label={`${t('Remove')} ${label}`} onClick={() => write(formats.filter((_, i) => i !== index))}>{t('Remove')}</Button>}
      </fieldset>;
    })}
  </Card>;
}
