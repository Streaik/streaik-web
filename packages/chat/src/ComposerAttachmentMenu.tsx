import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button } from '@streaik/themes';
import { useRef } from 'react';
import type { ReactNode } from 'react';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';

type DeferDialog = (open: () => void) => void;

export function ComposerAttachmentMenu({ label, container, disabled, side = 'top', direct, icon = 'add', onSelectFile, onSearchFiles, children }: {
  label: string; container: HTMLDivElement | null; disabled: boolean; side?: 'top' | 'bottom'; direct?: boolean;
  icon?: 'add' | 'attachment'; onSelectFile?: () => void; onSearchFiles?: () => void;
  children?: (deferDialog: DeferDialog) => ReactNode;
}) {
  const { t } = useAppTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const pendingDialog = useRef<(() => void) | undefined>(undefined);
  const button = <Button ref={trigger} className="chat-composer-icon" type="button" variant="subtle" aria-label={label} title={label}
    disabled={disabled} onClick={direct ? onSelectFile : undefined}><ChatIcon name={icon} /></Button>;
  if (direct) return button;
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild>{button}</Menu.Trigger>
    {container && <Menu.Portal container={container}>
      <Menu.Content className="chat-menu chat-composer-menu" side={side} align="start" sideOffset={6} collisionPadding={8} hideWhenDetached
        onCloseAutoFocus={event => {
          const open = pendingDialog.current;
          pendingDialog.current = undefined;
          if (!open || !trigger.current) return;
          event.preventDefault();
          // The dialog must remember the plus button, not a disappearing menu item.
          trigger.current.focus();
          open();
        }}>
        <Menu.Sub>
          <Menu.SubTrigger className="chat-menu-item" disabled={!onSelectFile}><ChatIcon name="attachment" />{t('Files')}<span className="chat-menu-arrow" aria-hidden="true">›</span></Menu.SubTrigger>
          <Menu.Portal container={container}>
            <Menu.SubContent className="chat-menu" sideOffset={4} collisionPadding={8} hideWhenDetached>
              <Menu.Item className="chat-menu-item" onSelect={onSelectFile}><ChatIcon name="attachment" />{t('Select')}</Menu.Item>
              <Menu.Item className="chat-menu-item" aria-haspopup="dialog" disabled={!onSearchFiles}
                onSelect={() => { pendingDialog.current = onSearchFiles; }}><ChatIcon name="search" />{t('Search')}</Menu.Item>
            </Menu.SubContent>
          </Menu.Portal>
        </Menu.Sub>
        {children?.(open => { pendingDialog.current = open; })}
      </Menu.Content>
    </Menu.Portal>}
  </Menu.Root>;
}
