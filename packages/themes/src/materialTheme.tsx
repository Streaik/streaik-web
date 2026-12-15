import { createTheme, ThemeProvider } from '@mui/material/styles';
import type { CSSProperties, ReactNode } from 'react';
import type { ThemeEnv } from './contract';

const fontFamily = 'Roboto, "Segoe UI", system-ui, sans-serif';
const light = {
  background: '#faf8ff', surface: '#ffffff', soft: '#eeeaf7', ink: '#1d1b24', muted: '#565260',
  border: '#cec8da', action: '#5b4695', onAction: '#ffffff', danger: '#b3261e',
};
const dark: typeof light = {
  background: '#15131c', surface: '#1d1a26', soft: '#2b2738', ink: '#f0ebf8', muted: '#c8c1d3',
  border: '#544e62', action: '#d0c0ff', onAction: '#302054', danger: '#ffb4ab',
};
const tones = { light, dark };

function makeTheme(mode: ThemeEnv['scheme']) {
  const c = tones[mode];
  return createTheme({
    palette: {
      mode, primary: { main: c.action, contrastText: c.onAction }, error: { main: c.danger },
      background: { default: c.background, paper: c.surface }, text: { primary: c.ink, secondary: c.muted }, divider: c.border,
    },
    shape: { borderRadius: 12 },
    typography: { fontFamily, button: { textTransform: 'none', fontWeight: 600 } },
    components: {
      MuiButton: { defaultProps: { disableElevation: true } },
      MuiInputBase: { defaultProps: { disableInjectingGlobalStyles: true } },
    },
  });
}

const themes = { light: makeTheme('light'), dark: makeTheme('dark') };

// Keep the provider inside the Material primitives. Replacing a provider around
// the app when the adapter changes would remount the dialog and composer state.
export function MaterialScope({ scheme, children }: { scheme: ThemeEnv['scheme']; children: ReactNode }) {
  return <ThemeProvider theme={themes[scheme]}>{children}</ThemeProvider>;
}

export function materialStyle({ scheme }: ThemeEnv) {
  const c = tones[scheme];
  return {
    '--background': c.background, '--surface': c.surface, '--soft': c.soft, '--foreground': c.ink, '--muted': c.muted,
    '--border': c.border, '--action': c.action, '--on-action': c.onAction, '--focus': c.action, '--danger': c.danger,
    '--radius': '.75rem', fontFamily,
  } as CSSProperties;
}
