import { ConfigProvider, theme } from 'antd';
import type { ThemeConfig } from 'antd';
import type { CSSProperties, ReactNode } from 'react';
import type { ThemeEnv } from './contract';

const fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const light = {
  background: '#f5f7fb', surface: '#ffffff', soft: '#f0f5ff', ink: '#1f1f1f', muted: '#595959',
  border: '#d9d9d9', action: '#1677ff', onAction: '#ffffff', danger: '#ff4d4f',
};
const dark: typeof light = {
  background: '#141414', surface: '#1f1f1f', soft: '#111b33', ink: '#f5f5f5', muted: '#bfbfbf',
  border: '#434343', action: '#1668dc', onAction: '#ffffff', danger: '#ff7875',
};
const tones = { light, dark };

function configForScheme(scheme: ThemeEnv['scheme']): ThemeConfig {
  const c = tones[scheme];
  return {
    algorithm: scheme === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      colorPrimary: c.action,
      colorBgBase: c.background,
      colorTextBase: c.ink,
      colorError: c.danger,
      borderRadius: 8,
      fontFamily,
    },
    components: {
      Button: { controlHeight: 36 },
      Input: { controlHeight: 36 },
      Select: { controlHeight: 36 },
      Tabs: { itemColor: c.muted, itemSelectedColor: c.action, itemActiveColor: c.action },
    },
  };
}

const configs = { light: configForScheme('light'), dark: configForScheme('dark') };

export function AntDesignScope({ scheme, children }: { scheme: ThemeEnv['scheme']; children: ReactNode }) {
  return <ConfigProvider theme={configs[scheme]} getPopupContainer={trigger =>
    trigger?.closest('dialog') ?? trigger?.closest('.streaik-theme') ?? trigger?.parentElement ?? document.body}>
    {children}
  </ConfigProvider>;
}

export function antDesignStyle({ scheme }: ThemeEnv) {
  const c = tones[scheme];
  return {
    '--background': c.background, '--surface': c.surface, '--soft': c.soft, '--foreground': c.ink, '--muted': c.muted,
    '--border': c.border, '--action': c.action, '--on-action': c.onAction, '--focus': c.action, '--danger': c.danger,
    '--radius': '.5rem', fontFamily,
  } as CSSProperties;
}
