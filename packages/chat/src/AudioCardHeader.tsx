import * as Menu from '@radix-ui/react-dropdown-menu';
import { Tooltip } from '@streaik/themes';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { CatalogMark } from './CatalogMark';
import { ChatIcon } from './ChatIcon';
import { providerFavicon } from './favicons';
import { useAppTranslation } from './i18n';
import { MessageTime } from './MessageTime';
import './audioCards.css';

export function AudioCardHeader({ model, description, timestamp, badges, name, showProviderLogo, menuContainer, onDelete, deleting }: {
  model: string; description?: string; timestamp: string | number; badges?: ReactNode; name: string;
  showProviderLogo: boolean; menuContainer: HTMLDivElement | null; onDelete: () => void; deleting?: boolean;
}) {
  const { t } = useAppTranslation();
  const [loadedProvider, setLoadedProvider] = useState<string>();
  const slash = model.indexOf('/');
  const provider = showProviderLogo && slash > 0 ? model.slice(0, slash) : '';
  return <header className="audio-card-header">
    <div className="catalog-card-title">
      {provider && providerFavicon(provider) && <CatalogMark provider={provider} name={provider}
        onImageStatusChange={loaded => setLoadedProvider(loaded ? provider : undefined)} />}
      <div className="audio-card-identity">
        <h2 title={model}>{provider && provider === loadedProvider ? model.slice(slash + 1) || model : model}</h2>
        {description && <p title={description}>{description}</p>}
        <div className="audio-card-badges">
          <MessageTime timestamp={timestamp} className="chat-badge" />
          {badges}
        </div>
      </div>
    </div>
    <Menu.Root modal={false}>
      <Tooltip content={t('More actions')}><Menu.Trigger type="button" className="chat-row-button"
        aria-label={t('More actions for {{title}}', { title: name })}><ChatIcon name="moreVertical" /></Menu.Trigger></Tooltip>
      {menuContainer && <Menu.Portal container={menuContainer}>
        <Menu.Content className="chat-menu" align="end" sideOffset={4} collisionPadding={8} hideWhenDetached>
          <Menu.Item className="chat-menu-item" data-danger disabled={deleting} onSelect={onDelete}>
            <ChatIcon name="trash" /> {t('Delete')}
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>}
    </Menu.Root>
  </header>;
}
