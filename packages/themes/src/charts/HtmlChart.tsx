import type { ChartRendererProps } from '../contract';
import ChartJsPlot from './ChartJsPlot';

const palettes = {
  light: ['#2563eb', '#0f766e', '#b45309', '#a21caf', '#be123c', '#4d7c0f', '#4338ca', '#0369a1'],
  dark: ['#60a5fa', '#2dd4bf', '#fbbf24', '#e879f9', '#fb7185', '#a3e635', '#a5b4fc', '#38bdf8'],
};

export default function HtmlChart({ spec, formatValue, scheme }: ChartRendererProps) {
  const dark = scheme === 'dark';
  return <ChartJsPlot spec={spec} formatValue={formatValue} colors={{ palette: palettes[scheme],
    ink: dark ? '#e4e4e7' : '#3f3f46', grid: dark ? '#303036' : '#e4e4e7',
    surface: dark ? '#0b0b0d' : '#ffffff' }} />;
}
