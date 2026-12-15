import '@ant-design/v5-patch-for-react-19';
import { Button, Input, Select, Switch } from 'antd';
import { cloneElement, lazy } from 'react';
import type { ThemeAdapter } from './contract';
import { lucideIcons } from './lucideIcons';
import { tabIndexForKey } from './tabNavigation';
import { AntDesignScope, antDesignStyle } from './antdesignTheme';
import './antdesign.css';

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
  Tooltip: ({ children, content }) => cloneElement(children, { title: content }),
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
