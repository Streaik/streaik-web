import type { ChartRendererProps } from '../contract';
import ChartJsPlot from './ChartJsPlot';

// Bootstrap 5.3's blue, teal, orange, purple, red, green, indigo and cyan scales.
const colors = {
  light: { palette: ['#0d6efd', '#13795b', '#ca6510', '#6f42c1', '#dc3545', '#146c43', '#520dc2', '#087990'],
    ink: '#495057', grid: '#dee2e6', surface: '#ffffff' },
  dark: { palette: ['#6ea8fe', '#79dfc1', '#feb272', '#a98eda', '#ea868f', '#75b798', '#a370f7', '#6edff6'],
    ink: '#dee2e6', grid: '#495057', surface: '#212529' },
};

export default function BootstrapChart({ spec, formatValue, scheme }: ChartRendererProps) {
  return <ChartJsPlot spec={spec} formatValue={formatValue} colors={colors[scheme]} />;
}
