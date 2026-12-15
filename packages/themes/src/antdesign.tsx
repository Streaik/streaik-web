import '@ant-design/v5-patch-for-react-19';
import { Button, Input, Select, Switch, Tooltip as AntTooltip } from 'antd';
import { cloneElement, lazy, useState } from 'react';
import type { HTMLAttributes, ReactElement, Ref } from 'react';
import type { ThemeAdapter } from './contract';
import { lucideIcons } from './lucideIcons';
import { tabIndexForKey } from './tabNavigation';
import { AntDesignScope, antDesignStyle } from './antdesignTheme';
import './antdesign.css';

type AnchorProps = HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> };

// Ant Design replaces aria-describedby on its child. Merge it back into the real trigger without adding a DOM wrapper.
function TooltipAnchor({ anchor, describe, 'aria-describedby': hintId, ...props }: AnchorProps & {
  anchor: ReactElement<AnchorProps>; describe: boolean;
}) {
  const describedBy = anchor.props['aria-describedby'];
  return cloneElement(anchor, {
    ...props,
    'aria-describedby': describe && hintId ? [describedBy, hintId].filter(Boolean).join(' ') : describedBy,
    onFocus: event => {
      // Closing a native dialog can restore focus to this trigger without a new keyboard interaction.
      if (event.relatedTarget instanceof Element && event.relatedTarget.closest('dialog:not([open])')) anchor.props.onFocus?.(event);
      else props.onFocus?.(event);
    },
  });
}

const Tooltip: ThemeAdapter['Tooltip'] = ({ scheme, children, content, visualOnly, side = 'top' }) => {
  const [open, setOpen] = useState(false);
  if (!content && open) setOpen(false);
  const visible = !!content && open;
  const anchor = children as ReactElement<AnchorProps>;
  return <AntDesignScope scheme={scheme}>
    <AntTooltip title={content} placement={side} trigger={content ? ['hover', 'focus'] : []}
      open={visible} onOpenChange={setOpen} destroyOnHidden>
      <TooltipAnchor {...anchor.props} anchor={anchor} describe={visible && !visualOnly} onKeyDown={event => {
        anchor.props.onKeyDown?.(event);
        if (!visible || event.key !== 'Escape' || event.defaultPrevented) return;
        setOpen(false);
        if (!visualOnly) { event.preventDefault(); event.stopPropagation(); }
      }} />
    </AntTooltip>
  </AntDesignScope>;
};

type ThemeOption = { value: string; label: string; disabled?: boolean; group?: { id: string; label: string } };

function optionsWithGroups(options: readonly ThemeOption[]) {
  const grouped = new Map<string, { key: string; label: string; options: { value: string; label: string; disabled?: boolean }[] }>();
  const direct: { value: string; label: string; disabled?: boolean }[] = [];
  for (const option of options) {
    if (!option.group) {
      direct.push({ value: option.value, label: option.label, disabled: option.disabled });
      continue;
    }
    const existing = grouped.get(option.group.id) ?? { key: option.group.id, label: option.group.label, options: [] };
    existing.options.push({ value: option.value, label: option.label, disabled: option.disabled });
    grouped.set(option.group.id, existing);
  }
  return [...direct, ...grouped.values()];
}

export const antdesign: ThemeAdapter = {
  Chart: lazy(() => import('./charts/AntDesignChart')),
  CsvTable: lazy(() => import('./csv/AntDesignCsvTable')),
  icons: lucideIcons,
  parse: () => ({}),
  style: antDesignStyle,
  Tooltip,
  TabList: ({ scheme, label, className, items, value, onValueChange }) => <AntDesignScope scheme={scheme}>
    <div className={`streaik-ant-tabs ${className ?? ''}`} data-themed-tabs="antdesign" role="tablist" aria-label={label}>
      {items.map((item, index) => <button key={item.id} id={item.id} type="button" role="tab" aria-controls={item.panelId}
        aria-selected={value === item.value} disabled={item.disabled} tabIndex={value === item.value ? 0 : -1}
        className="streaik-ant-tab" onClick={() => onValueChange(item.value)} onKeyDown={event => {
          const next = tabIndexForKey(event.key, index, items);
          if (next === undefined) return;
          event.preventDefault();
          onValueChange(items[next].value);
          event.currentTarget.ownerDocument.getElementById(items[next].id)?.focus();
        }}>
        {item.icon}{item.label}
      </button>)}
    </div>
  </AntDesignScope>,
  Button: ({ scheme, preferences: _preferences, variant, type = 'button', color: _color, ...props }) => <AntDesignScope scheme={scheme}>
    <Button {...props} htmlType={type} type={variant === 'primary' ? 'primary' : variant === 'subtle' ? 'text' : 'default'} />
  </AntDesignScope>,
  Switch: ({ scheme, preferences: _preferences, checked, disabled, id, onCheckedChange, ...aria }) => <AntDesignScope scheme={scheme}>
    <Switch id={id} checked={checked} disabled={disabled} onChange={next => onCheckedChange?.(next)} {...aria} />
  </AntDesignScope>,
  Select: ({ scheme, preferences: _preferences, label, id, className, value, options, onValueChange, disabled,
    placeholder, required, 'aria-describedby': describedBy, 'aria-invalid': invalid }) => <AntDesignScope scheme={scheme}>
    <Select id={id} className={className} value={value || undefined} options={optionsWithGroups(options)}
      disabled={disabled} aria-label={label} aria-describedby={describedBy} aria-invalid={invalid} aria-required={required}
      placeholder={placeholder} status={invalid ? 'error' : undefined} onChange={next => onValueChange(String(next))} />
  </AntDesignScope>,
  Input: ({ scheme, preferences: _preferences, ref: _ref, ...props }) => <AntDesignScope scheme={scheme}><Input {...props} /></AntDesignScope>,
  Textarea: ({ scheme, preferences: _preferences, ref: _ref, ...props }) => <AntDesignScope scheme={scheme}>
    <Input.TextArea {...props} autoSize={{ minRows: 3, maxRows: 12 }} />
  </AntDesignScope>,
};
