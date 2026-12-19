import { TabList } from '@streaik/themes';
import type { IconName } from '@streaik/themes';
import { useId } from 'react';
import type { ReactNode } from 'react';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';

const sourceIcons: Readonly<Partial<Record<string, IconName>>> = {
  all: 'grid', local: 'local', central: 'website', favorites: 'favorite', available: 'check',
};

export function CatalogSourceTabs<T extends string>({ label, tabs, value, onChange, children }: {
  label: string; tabs: readonly { value: T; label: string; icon?: IconName }[]; value: T; onChange: (value: T) => void; children: ReactNode;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  return <>
    <TabList className="catalog-tabs" label={label} moreLabel={t('More tabs')} value={value} onValueChange={onChange}
      items={tabs.map(tab => {
        const icon = tab.icon ?? sourceIcons[tab.value];
        return { ...tab, id: `${id}-${tab.value}`, panelId: `${id}-results`, icon: icon && <ChatIcon name={icon} /> };
      })} />
    <section className="catalog-source-panel" role="tabpanel" id={`${id}-results`} aria-labelledby={`${id}-${value}`} tabIndex={0}>
      {children}
    </section>
  </>;
}
