import type { ChartRendererProps } from '../contract';
import ChartJsPlot from './ChartJsPlot';

const colors = {
  light: { palette: ['#1677ff', '#13c2c2', '#faad14', '#722ed1', '#ff4d4f', '#52c41a', '#2f54eb', '#fa8c16'],
    ink: '#262626', grid: '#e5e5e5', surface: '#ffffff' },
  dark: { palette: ['#1668dc', '#36cfc9', '#ffc53d', '#9254de', '#ff7875', '#73d13d', '#597ef7', '#ffa940'],
    ink: '#f5f5f5', grid: '#434343', surface: '#1f1f1f' },
};

export default function AntDesignChart({ spec, formatValue, scheme }: ChartRendererProps) {
  return <ChartJsPlot spec={spec} formatValue={formatValue} colors={colors[scheme]} />;
}
