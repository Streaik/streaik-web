import MuiButton from '@mui/material/Button';
import NativeSelect from '@mui/material/NativeSelect';
import OutlinedInput from '@mui/material/OutlinedInput';
import MuiSwitch from '@mui/material/Switch';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import MuiTooltip from '@mui/material/Tooltip';
import { cloneElement, lazy, useId, useRef, useState } from 'react';
import type { HTMLAttributes, ReactElement } from 'react';
import type { ThemeAdapter } from './contract';
import { lucideIcons } from './lucideIcons';
import { MaterialScope, materialStyle } from './materialTheme';
import { nativeSelectOptions } from './selectOptions';
import './material.css';

const Tooltip: ThemeAdapter['Tooltip'] = ({ scheme, children, content, visualOnly, side = 'top', defaultOpen = false }) => {
  const anchor = useRef<HTMLElement>(null);
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  if (!content) return children;
  const trigger = children as ReactElement<HTMLAttributes<HTMLElement>>;
  return <MaterialScope scheme={scheme}>
    <MuiTooltip ref={anchor} id={id} title={<>{content}</>} describeChild placement={side} enterDelay={0}
      open={open} onOpen={() => setOpen(true)} onClose={() => setOpen(false)}
      slotProps={{ popper: {
        // Native dialogs are in the top layer, above a body-level portal.
        container: () => anchor.current?.closest('dialog') ?? anchor.current?.closest('.streaik-theme') ?? null,
        popperOptions: { strategy: 'fixed' }, 'aria-hidden': visualOnly || undefined,
      } }}>
      {cloneElement(trigger, {
        'aria-describedby': open && !visualOnly
          ? [trigger.props['aria-describedby'], id].filter(Boolean).join(' ') : trigger.props['aria-describedby'],
        onKeyDown: event => {
          trigger.props.onKeyDown?.(event);
          if (!open || event.key !== 'Escape' || event.defaultPrevented) return;
          setOpen(false);
          if (!visualOnly) { event.preventDefault(); event.stopPropagation(); }
        },
      })}
    </MuiTooltip>
  </MaterialScope>;
};

const TabList: ThemeAdapter['TabList'] = ({ scheme, label, className, items, value, onValueChange }) => {
  // These callers use the shared side-rail layout. Other tab lists scroll horizontally.
  const vertical = className?.split(/\s+/).includes('chat-settings-tabs');
  return <MaterialScope scheme={scheme}>
    <Tabs aria-label={label} className={className} data-themed-tabs="material" value={value}
      orientation={vertical ? 'vertical' : 'horizontal'} variant={vertical ? 'standard' : 'scrollable'}
      scrollButtons={false} selectionFollowsFocus onChange={(_, next: string) => onValueChange(next)}>
      {items.map(item => <Tab key={item.id} value={item.value} id={item.id} aria-controls={item.panelId}
        aria-label={item.label} disabled={item.disabled} icon={item.icon} iconPosition="start"
        label={<span>{item.label}</span>} disableRipple />)}
    </Tabs>
  </MaterialScope>;
};

export const material: ThemeAdapter = {
  Chart: lazy(() => import('./charts/MaterialChart')),
  CsvTable: lazy(() => import('./csv/MaterialCsvTable')),
  DateTimeInput: lazy(() => import('./MaterialDateTimeInput')),
  icons: lucideIcons,
  parse: () => ({}),
  style: materialStyle,
  Tooltip,
  TabList,
  Button: ({ scheme, preferences: _preferences, variant, ...props }) => <MaterialScope scheme={scheme}>
    <MuiButton {...props} variant={variant === 'primary' ? 'contained' : variant === 'subtle' ? 'text' : 'outlined'}
      color={variant === 'primary' ? 'primary' : 'inherit'} />
  </MaterialScope>,
  Switch: ({ scheme, preferences: _preferences, checked, disabled, id, onCheckedChange, ...aria }) => <MaterialScope scheme={scheme}>
    <MuiSwitch size="small" checked={checked} disabled={disabled}
      slotProps={{ input: { id, role: 'switch', ...aria } }} onChange={event => onCheckedChange?.(event.currentTarget.checked)} />
  </MaterialScope>,
  Select: ({ scheme, label, id, className, value, options, onValueChange, disabled, placeholder, required,
    'aria-describedby': describedBy, 'aria-invalid': invalid }) => <MaterialScope scheme={scheme}>
    <NativeSelect className={className} value={value} disabled={disabled} required={required} error={invalid}
      variant="outlined" input={<OutlinedInput size="small" />}
      inputProps={{ id, 'aria-label': label, 'aria-describedby': describedBy, 'aria-invalid': invalid }}
      onChange={event => onValueChange(event.currentTarget.value)}>
      {value === '' && <option value="" disabled>{placeholder}</option>}
      {nativeSelectOptions(options)}
    </NativeSelect>
  </MaterialScope>,
  Input: ({ scheme, preferences: _preferences, ref, id, className, type, value, defaultValue, disabled, readOnly,
    required, onChange, 'aria-invalid': invalid, ...input }) => <MaterialScope scheme={scheme}>
    <OutlinedInput id={id} className={className} type={type} inputRef={ref} value={value} defaultValue={defaultValue}
      disabled={disabled} readOnly={readOnly} required={required} error={invalid === true || invalid === 'true'}
      size="small" slotProps={{ input: { ...input, 'aria-invalid': invalid } }} onChange={onChange} />
  </MaterialScope>,
  Textarea: ({ scheme, preferences: _preferences, ref, id, className, value, defaultValue, disabled, readOnly,
    required, onChange, 'aria-invalid': invalid, ...input }) => <MaterialScope scheme={scheme}>
    <OutlinedInput id={id} className={`streaik-material-textarea ${className ?? ''}`} inputRef={ref}
      value={value} defaultValue={defaultValue} disabled={disabled} readOnly={readOnly} required={required}
      error={invalid === true || invalid === 'true'} multiline inputComponent="textarea"
      inputProps={{ ...input, 'aria-invalid': invalid }} onChange={onChange} />
  </MaterialScope>,
};
