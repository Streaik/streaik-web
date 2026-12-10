import { TabList } from '@streaik/themes';
import type { IconName } from '@streaik/themes';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';

export type DialogTab<T extends string> = readonly [key: T, label: string, icon?: IconName, disabled?: boolean];

export function DialogTabs<T extends string>({ id, label, tabs, value, onChange, className = 'chat-tool-tabs' }: {
  id: string; label: string; tabs: readonly DialogTab<T>[]; value: T; onChange: (tab: T) => void; className?: string;
}) {
  const { t } = useAppTranslation();
  return <TabList className={className} label={label} moreLabel={t('More tabs')} value={value} onValueChange={onChange}
    items={tabs.map(([key, title, icon, disabled]) => ({ value: key, id: `${id}-${key}-tab`, panelId: `${id}-${key}-panel`, label: title,
      icon: icon && <ChatIcon name={icon} />, disabled }))} />;
}
