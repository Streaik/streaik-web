import BootstrapButton from 'react-bootstrap/Button';
import FormControl from 'react-bootstrap/FormControl';
import FormSelect from 'react-bootstrap/FormSelect';
import BootstrapSwitch from 'react-bootstrap/Switch';
import Nav from 'react-bootstrap/Nav';
import Overlay from 'react-bootstrap/Overlay';
import BootstrapTooltip from 'react-bootstrap/Tooltip';
import { cloneElement, lazy, useId, useState } from 'react';
import type { ComponentPropsWithRef, HTMLAttributes, ReactElement } from 'react';
import type { ThemeAdapter } from './contract';
import { lucideIcons } from './lucideIcons';
import { nativeSelectOptions } from './selectOptions';
import { tabIndexForKey } from './tabNavigation';
import './bootstrap.scss';

const Tooltip: ThemeAdapter['Tooltip'] = ({ children, content, visualOnly, side = 'top', defaultOpen }) => {
  const id = useId();
  const [hovered, setHovered] = useState<HTMLElement | null>(null);
  const [focused, setFocused] = useState<HTMLElement | null>(null);
  const target = content ? hovered ?? focused : null;
  // Portaling to the body would put the tooltip outside the theme and behind native dialogs.
  const container = target?.closest('dialog') ?? target?.closest<HTMLElement>('.streaik-theme');
  const trigger = children as ReactElement<HTMLAttributes<HTMLElement>>;
  return <>
    {cloneElement(trigger, {
      ...(defaultOpen && { ref: setHovered }),
      'aria-describedby': target && container && !visualOnly
        ? [trigger.props['aria-describedby'], id].filter(Boolean).join(' ') : trigger.props['aria-describedby'],
      onMouseEnter: event => { trigger.props.onMouseEnter?.(event); setHovered(event.currentTarget); },
      onMouseLeave: event => { trigger.props.onMouseLeave?.(event); setHovered(null); },
      onFocus: event => { trigger.props.onFocus?.(event); setFocused(event.currentTarget); },
      onBlur: event => { trigger.props.onBlur?.(event); setFocused(null); },
      onKeyDown: event => {
        trigger.props.onKeyDown?.(event);
        if (event.key !== 'Escape' || !target || event.defaultPrevented) return;
        setHovered(null);
        setFocused(null);
        if (!visualOnly) { event.preventDefault(); event.stopPropagation(); }
      },
    })}
    {target && container && <Overlay target={target} container={container} show placement={side}
      flip transition={false} popperConfig={{ strategy: 'fixed' }}>
      {props => <BootstrapTooltip {...props} aria-hidden={visualOnly || undefined}>
        <span id={visualOnly ? undefined : id}>{content}</span>
      </BootstrapTooltip>}
    </Overlay>}
  </>;
};

// Nav supplies selection state, but it expects Tab.Container to own panel IDs.
// Streaik panels are already mounted by the callers and must keep their IDs.
function PanelTab({ panelId, ...props }: ComponentPropsWithRef<'button'> & { panelId: string }) {
  return <button {...props} aria-controls={panelId} />;
}

export const bootstrap: ThemeAdapter = {
  Chart: lazy(() => import('./charts/BootstrapChart')),
  CsvTable: lazy(() => import('./csv/BootstrapCsvTable')),
  icons: lucideIcons,
  parse: () => ({}),
  Tooltip,
  Button: ({ scheme: _scheme, preferences: _preferences, variant, ...props }) =>
    <BootstrapButton {...props} variant={variant === 'subtle' ? 'streaik-subtle' : variant ?? 'outline-secondary'} />,
  Switch: ({ scheme: _scheme, preferences: _preferences, onCheckedChange, ...props }) =>
    <BootstrapSwitch {...props} role="switch" onChange={event => onCheckedChange?.(event.currentTarget.checked)} />,
  Select: ({ label, id, className, value, options, onValueChange, disabled, placeholder, required, 'aria-describedby': describedBy, 'aria-invalid': invalid }) =>
    <FormSelect id={id} aria-label={label} aria-describedby={describedBy} aria-invalid={invalid} className={className} value={value}
      disabled={disabled} required={required} onChange={event => onValueChange(event.currentTarget.value)}>
      {value === '' && <option value="" disabled>{placeholder}</option>}
      {nativeSelectOptions(options)}
    </FormSelect>,
  Input: ({ scheme: _scheme, preferences: _preferences, ...props }) => <FormControl {...props} />,
  Textarea: ({ scheme: _scheme, preferences: _preferences, ...props }) => <FormControl as="textarea" {...props} />,
  TabList: ({ label, className, items, value, onValueChange }) =>
    <Nav variant="tabs" className={`streaik-bootstrap-tabs ${className ?? ''}`} data-themed-tabs="bootstrap" role="tablist" aria-label={label}
      activeKey={value} onSelect={key => { if (key !== null) onValueChange(key); }}>
      {items.map((item, index) => <Nav.Link as={PanelTab} type="button" key={item.id} id={item.id} eventKey={item.value}
        role="tab" panelId={item.panelId} disabled={item.disabled} onKeyDown={event => {
          const next = tabIndexForKey(event.key, index, items);
          if (next === undefined) return;
          event.preventDefault();
          onValueChange(items[next].value);
          event.currentTarget.ownerDocument.getElementById(items[next].id)?.focus();
        }}>{item.icon}{item.label}</Nav.Link>)}
    </Nav>,
};
