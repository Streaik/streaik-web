import type { ComponentPropsWithRef, ComponentPropsWithoutRef, ComponentType, CSSProperties, ReactElement } from 'react';

export type ColorMode = 'system' | 'light' | 'dark';
export type Preferences = Readonly<Record<string, string>>;
export type ThemeEnv = { scheme: Exclude<ColorMode, 'system'>; preferences: Preferences };
export type JsonViewerProps = { value: object | string | number | boolean | null; label?: string };
export type ChartRendererProps = { spec: ChartSpec; formatValue?: (value: number) => string } & ThemeEnv;
export type CsvTableRendererProps = CsvTableData & ThemeEnv;
export type ButtonProps = ComponentPropsWithRef<'button'> & { variant?: 'primary' | 'subtle' };
export type SwitchProps = {
  label: string;
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  hideLabel?: boolean;
  className?: string;
  title?: string;
  'aria-describedby'?: string;
};
type SwitchControlProps = Pick<SwitchProps, 'checked' | 'disabled' | 'onCheckedChange' | 'aria-describedby'> & {
  id: string;
  'aria-label'?: string;
};
export type TooltipProps = {
  content?: string; children: ReactElement<{ title?: string }>; visualOnly?: boolean; side?: 'top' | 'right' | 'bottom' | 'left';
  /** Show immediately for a transient, non-interactive anchor (e.g. a point on a map). */
  defaultOpen?: boolean;
};
export type TabItem<T extends string = string> = {
  value: T; id: string; panelId: string; label: string; icon?: ReactElement; disabled?: boolean; ariaLabel?: string; title?: string;
};
// Callers own the panels so switching themes doesn't remount forms or other panel content.
export type TabListProps<T extends string = string> = {
  label: string; moreLabel: string; className?: string; items: readonly TabItem<T>[]; value: T; onValueChange: (value: T) => void;
};
export type SelectGroup = { id: string; label: string };
export type SelectOption = { value: string; label: string; lang?: string; group?: SelectGroup };
export type SelectSearch = { label?: string; placeholder?: string; emptyMessage?: string; allowDeselect?: boolean; clearLabel?: string };
export type SelectProps = {
  multiple?: false;
  label: string;
  id?: string;
  className?: string;
  value: string;
  options: readonly SelectOption[];
  onValueChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  required?: boolean;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  /** Multi-selects search by default; pass false to show only the options. */
  search?: boolean | SelectSearch;
};
export type MultiSelectProps = Omit<SelectProps, 'multiple' | 'value' | 'onValueChange'> & {
  multiple: true;
  value: readonly string[];
  onValueChange: (value: string[]) => void;
  selectionSummary?: string;
};
export type InputProps = Omit<ComponentPropsWithRef<'input'>, 'children' | 'size' | 'value' | 'defaultValue' | 'type'> & {
  type?: 'text' | 'email' | 'url' | 'date' | 'datetime-local' | 'number'; value?: string; defaultValue?: string;
};
export type DateTimeInputProps = Pick<InputProps, 'id' | 'className' | 'required' | 'aria-labelledby' | 'aria-describedby' | 'aria-invalid'> & {
  value: string;
  // Local date/time, an empty string when cleared, or null for an incomplete/invalid edit.
  onValueChange: (value: string | null) => void;
};
export type TextareaProps = Omit<ComponentPropsWithRef<'textarea'>, 'value' | 'defaultValue'> & { value?: string; defaultValue?: string };
export type ThemeSettingsProps = ThemeEnv & { onChange: (value: Preferences) => void; translate: (key: string) => string };
export type IconName = 'images' | 'videos' | 'models' | 'providers' | 'usage' | 'route' | 'agents' | 'plugins' | 'sidebar' | 'compose' | 'user' | 'settings' | 'logout' | 'more' | 'moreVertical' | 'pin' | 'unpin' | 'trash' |
  'local' | 'hosted' | 'choice' | 'configuration' | 'favorite' | 'mcp' | 'structure' | 'attention' |
  'copy' | 'download' | 'upload' | 'preview' | 'check' | 'tokens' | 'cost' | 'timer' | 'speed' | 'play' | 'pause' | 'stop' | 'send' | 'search' | 'chevronDown' | 'chevronRight' | 'key' | 'lock' | 'lockOpen' | 'add' | 'edit' | 'palette' | 'refresh' | 'tag' |
  'back' | 'close' | 'website' | 'docs' | 'pricing' | 'terms' | 'privacy' | 'console' | 'info' | 'brain' | 'tool' | 'attachment' | 'link' | 'mic' | 'micOff' | 'input' | 'output' |
  'grid' | 'language' | 'decision' | 'ranking' | 'realtime' | 'transcription' | 'embedding' | 'audio' | 'moderation' | 'shapes' | 'contextWindow' | 'outputLimit';
type IconGlyphProps = Pick<ComponentPropsWithoutRef<'svg'>, 'className' | 'width' | 'height' | 'aria-hidden' | 'focusable'>;
export type IconSet = Readonly<Record<IconName, ComponentType<IconGlyphProps>>>;
export type ThemeAdapter = {
  JsonViewer?: ComponentType<JsonViewerProps & ThemeEnv>;
  Chart: ComponentType<ChartRendererProps>;
  CsvTable: ComponentType<CsvTableRendererProps>;
  Button: ComponentType<ButtonProps & ThemeEnv>;
  Switch: ComponentType<SwitchControlProps & ThemeEnv>;
  Tooltip: ComponentType<TooltipProps & ThemeEnv>;
  TabList: ComponentType<TabListProps & ThemeEnv>;
  VerticalTabList?: ComponentType<TabListProps & ThemeEnv>;
  Select: ComponentType<SelectProps & ThemeEnv>;
  Input: ComponentType<InputProps & ThemeEnv>;
  DateTimeInput?: ComponentType<DateTimeInputProps & ThemeEnv>;
  Textarea: ComponentType<TextareaProps & ThemeEnv>;
  icons: IconSet;
  Settings?: ComponentType<ThemeSettingsProps>;
  parse: (settings: unknown) => Preferences;
  style?: (env: ThemeEnv) => CSSProperties;
};

// Each adapter declares supported values; the first choice is its default.
// Stored values are never interpolated into CSS before passing this check.
export function choices(schema: Readonly<Record<string, readonly [string, ...string[]]>>) {
  return (input: unknown): Preferences => {
    const source = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
    return Object.fromEntries(Object.entries(schema).map(([key, allowed]) => [key,
      Object.hasOwn(source, key) && typeof source[key] === 'string' && allowed.includes(source[key]) ? source[key] : allowed[0],
    ]));
  };
}
import type { ChartSpec } from './charts/spec';
import type { CsvTableData } from './csv/types';
