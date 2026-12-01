import type { ImageFileInput } from '@streaik/gateway';
import { Button } from '@streaik/themes';
import { useEffect, useId, useState } from 'react';
import { attachmentByteLimit, fileMediaType } from './chatAttachments';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';

export function ImageFileField({ label, value, onChange, removeOnly }: {
  label: string; value?: ImageFileInput; onChange: (value?: ImageFileInput) => void; removeOnly?: boolean;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const [preview, setPreview] = useState('');
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    if (!value) { setPreview(''); return; }
    const url = URL.createObjectURL(value.file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [value]);
  return <div className="image-file-setting">
    {removeOnly ? <span>{label}</span> : <label htmlFor={id}>{label}</label>}
    {!removeOnly && <input id={id} type="file" accept="image/*" onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (!file) return;
      const mediaType = fileMediaType(file);
      const valid = mediaType.startsWith('image/') && file.size > 0 && file.size <= attachmentByteLimit;
      setInvalid(!valid);
      if (valid) onChange({ file, mediaType });
    }} />}
    {invalid && <span role="alert">{t('Choose an image file up to 10 MB.')}</span>}
    {value && <div className="image-file-preview">
      {preview && <img src={preview} alt="" />}
      <span>{value.file.name}</span>
      <Button type="button" variant="subtle" aria-label={t('Remove {{name}}', { name: value.file.name })} onClick={() => { setInvalid(false); onChange(); }}><ChatIcon name="close" /></Button>
    </div>}
  </div>;
}
