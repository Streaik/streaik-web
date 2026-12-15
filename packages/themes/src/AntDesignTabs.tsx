import { Tabs } from 'antd';
import { useId, useLayoutEffect, useRef } from 'react';
import type { ComponentRef } from 'react';
import { AntDesignScope } from './antdesignTheme';
import type { TabItem, TabListProps, ThemeEnv } from './contract';
import { tabIndexForKey } from './tabNavigation';

// Ant Design 5 generates its own IDs and has no per-trigger ARIA props. Keep the links to the app's panels,
// including when the label is rendered in the native overflow popup.
function linkTab(label: HTMLSpanElement | null, item: TabItem) {
  const trigger = label?.closest('[role=tab], [role=option]');
  if (!trigger) return;
  if (trigger.getAttribute('role') === 'tab') {
    trigger.id = item.id;
    if (item.title) trigger.setAttribute('title', item.title);
    else trigger.removeAttribute('title');
  }
  trigger.setAttribute('aria-controls', item.panelId);
  trigger.setAttribute('aria-label', item.ariaLabel ?? item.label);
}

export function AntDesignTabs({ scheme, label, moreLabel, className, items, value, onValueChange, vertical }:
  TabListProps & ThemeEnv & { vertical?: boolean }) {
  const id = useId();
  const ref = useRef<ComponentRef<typeof Tabs>>(null);
  useLayoutEffect(() => {
    const root = ref.current?.nativeElement;
    root?.querySelector('[role=tablist]')?.setAttribute('aria-label', label);
    root?.querySelector('.ant-tabs-nav-more')?.setAttribute('aria-label', moreLabel);
  }, [label, moreLabel]);

  return <AntDesignScope scheme={scheme}>
    <Tabs ref={ref} id={id} className={className} data-themed-tabs="antdesign" activeKey={value}
      tabPosition={vertical ? 'left' : 'top'} onChange={onValueChange} locale={{ dropdownAriaLabel: moreLabel }}
      more={{ trigger: ['click'] }} items={items.map(item => ({
        key: item.value, disabled: item.disabled, icon: item.icon,
        label: <span className="streaik-ant-tab-label" ref={node => linkTab(node, item)}>{item.label}</span>,
      }))}
      onTabClick={(key, event) => {
        // Selecting an overflow option should put focus back on the now-visible tab.
        const target = event.target as Element;
        if (!target.closest('[role=option], .ant-tabs-nav-more')) return;
        const item = items.find(item => item.value === key);
        if (item) target.ownerDocument.getElementById(item.id)?.focus();
      }}
      onKeyDownCapture={event => {
        const target = event.target as Element;
        if (event.key === 'Escape' && target.closest('.ant-tabs-nav-more[aria-expanded=true]')) {
          // Let the dropdown handle Escape without dismissing the parent modal.
          event.preventDefault();
          return;
        }
        const trigger = target.closest('[role=tab]');
        const current = items.findIndex(item => item.id === trigger?.id);
        if (current === -1) return;
        // Match the app's automatic activation while letting Ant Design manage scrolling on focus.
        let { key } = event;
        if (vertical) {
          if (key === 'ArrowLeft' || key === 'ArrowRight') return;
          if (key === 'ArrowUp') key = 'ArrowLeft';
          if (key === 'ArrowDown') key = 'ArrowRight';
        }
        const next = tabIndexForKey(key, current, items);
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        const item = items[next];
        onValueChange(item.value);
        target.ownerDocument.getElementById(item.id)?.focus();
      }} />
  </AntDesignScope>;
}
