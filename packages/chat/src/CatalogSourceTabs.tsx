import { TabList } from '@streaik/themes';
import { useId } from 'react';
import type { ReactNode } from 'react';
import { useAppTranslation } from './i18n';

export function CatalogSourceTabs<T extends string>({ label, tabs, value, onChange, children }: {
  label: string; tabs: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void; children: ReactNode;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  return <>
    <TabList className="catalog-tabs" label={label} moreLabel={t('More tabs')} value={value} onValueChange={onChange}
      items={tabs.map(tab => ({ ...tab, id: `${id}-${tab.value}`, panelId: `${id}-results` }))} />
    <section className="catalog-source-panel" role="tabpanel" id={`${id}-results`} aria-labelledby={`${id}-${value}`} tabIndex={0}>
      {children}
    </section>
  </>;
}
