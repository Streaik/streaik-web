import { imageSource } from '@streaik/gateway';
import type { ImageResponse } from '@streaik/gateway';
import { ChatIcon } from './ChatIcon';
import { browserNumberFormat, useAppTranslation } from './i18n';
import { MediaDetails } from './MediaDetails';

const costFormat = browserNumberFormat({ minimumFractionDigits: 2, maximumFractionDigits: 8 });

function imageDetails({ response, providerMetadata, images }: ImageResponse) {
  const gateway = providerMetadata?.gateway;
  const cost = gateway && typeof gateway === 'object' && 'cost' in gateway ? gateway.cost : undefined;
  return {
    model: response.modelId?.trim(),
    amount: typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? costFormat.format(cost) : undefined,
    batch: images.length > 1,
  };
}

export function ImageBadges({ response }: { response: ImageResponse }) {
  const { t } = useAppTranslation();
  const { model, amount, batch } = imageDetails(response);
  if (!model && !amount) return null;
  return <span className="image-badges" aria-hidden="true">
    {model && <span className="chat-badge" title={model}><ChatIcon name="models" /><span>{model}</span></span>}
    {amount && <span className="chat-badge" title={t(batch ? 'Batch cost' : 'Gateway cost')}><ChatIcon name="cost" />
      <span>{batch ? t('Batch: {{amount}}', { amount }) : amount}</span></span>}
  </span>;
}

export function ImagePreview({ image, response, onClose }: { image: string; response: ImageResponse; onClose: () => void }) {
  const { t } = useAppTranslation();
  const source = imageSource(image);
  const mime = source.slice(5, source.indexOf(';')).toLowerCase();
  const subtype = mime.slice(6);
  const extension = subtype === 'jpeg' ? 'jpg' : subtype === 'svg+xml' ? 'svg' : subtype;
  return <MediaDetails image title={t('Image preview')} result={response} batch={response.images.length > 1} onClose={onClose}
    primary={{ id: 'preview', label: mime, content: <img src={source} alt={t('Generated image')} /> }}
    action={<a className="chat-row-button" aria-label={t('Download')} title={t('Download')} href={source}
      download={`streaik-image.${extension}`}><ChatIcon name="download" /></a>} />;
}
