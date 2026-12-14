import * as RadixSelect from '@radix-ui/react-select';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { useCallback, useState } from 'react';
import type { SelectProps } from './contract';
import { groupSelectOptions } from './selectOptions';
import './dropdownSelect.css';

// Use the same trigger across theme changes so Radix can restore focus after selection.
export function DropdownSelect({ label, id, className = '', value, options, onValueChange, disabled, placeholder, required,
  'aria-describedby': describedBy, 'aria-invalid': invalid }: SelectProps) {
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const attach = useCallback((node: HTMLButtonElement | null) => {
    if (node) setContainer(node.closest('dialog') ?? node.closest('.streaik-theme'));
  }, []);
  return <RadixSelect.Root value={value} disabled={disabled} required={required} onValueChange={onValueChange}>
    <RadixSelect.Trigger id={id} aria-label={label} aria-describedby={describedBy} aria-invalid={invalid} className={`ui-dropdown-select ${className}`} ref={attach}>
      <RadixSelect.Value placeholder={placeholder} />
      <RadixSelect.Icon asChild><ChevronDown className="ui-dropdown-select-icon" size={16} aria-hidden="true" focusable="false" /></RadixSelect.Icon>
    </RadixSelect.Trigger>
    {container && <RadixSelect.Portal container={container}>
      <RadixSelect.Content position="popper" align="start" sideOffset={4} className="ui-dropdown-select-content">
        <RadixSelect.ScrollUpButton className="ui-dropdown-select-scroll" aria-hidden="true"><ChevronUp size={16} focusable="false" /></RadixSelect.ScrollUpButton>
        <RadixSelect.Viewport>
          {groupSelectOptions(options).map(({ group, items }) => {
            const children = items.map(option => <RadixSelect.Item key={option.value} value={option.value} className="ui-dropdown-select-item">
              <RadixSelect.ItemText>{option.lang ? <span lang={option.lang}>{option.label}</span> : option.label}</RadixSelect.ItemText>
              <RadixSelect.ItemIndicator aria-hidden="true"><Check size={16} focusable="false" /></RadixSelect.ItemIndicator>
            </RadixSelect.Item>);
            return group ? <RadixSelect.Group key={group.id} className="ui-dropdown-select-group">
              <RadixSelect.Label className="ui-dropdown-select-label">{group.label}</RadixSelect.Label>{children}
            </RadixSelect.Group> : children;
          })}
        </RadixSelect.Viewport>
        <RadixSelect.ScrollDownButton className="ui-dropdown-select-scroll" aria-hidden="true"><ChevronDown size={16} focusable="false" /></RadixSelect.ScrollDownButton>
      </RadixSelect.Content>
    </RadixSelect.Portal>}
  </RadixSelect.Root>;
}
