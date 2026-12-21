import { BarChart } from '@mui/x-charts/BarChart';
import { LineChart } from '@mui/x-charts/LineChart';
import { PieChart } from '@mui/x-charts/PieChart';
import type { ChartRendererProps } from '../contract';
import { MaterialScope } from '../materialTheme';

const palette = {
  light: ['#5b4695', '#006a66', '#a34069', '#805817', '#255da1', '#4b632b', '#9e4535', '#555c80'],
  dark: ['#d0c0ff', '#78d8d0', '#ffb0d0', '#f7c580', '#a7c7ff', '#b9d58d', '#ffb4a5', '#c0c5ed'],
};

export default function MaterialChart({ spec, formatValue, scheme }: ChartRendererProps) {
  const { labels, series, title, type } = spec;
  const shared = {
    title, colors: palette[scheme], skipAnimation: true,
    slotProps: { legend: { position: { vertical: 'bottom', horizontal: 'center' } }, tooltip: { disablePortal: true } },
  } as const;
  const cartesian = {
    ...shared,
    series: series.map(({ name, values }) => ({ label: name, data: [...values],
      valueFormatter: formatValue && ((value: number | null) => value === null ? null : formatValue(value)) })),
    yAxis: formatValue && [{ valueFormatter: formatValue }],
    grid: { horizontal: true },
  };
  return <MaterialScope scheme={scheme}>
    <div className="streaik-chart-plot streaik-material-chart" data-chart-type={type}>
      {type === 'doughnut' ? <PieChart {...shared} series={[{
        innerRadius: '57%', outerRadius: '92%', paddingAngle: 2, cornerRadius: 4,
        valueFormatter: formatValue && (item => formatValue(item.value)),
        data: labels.map((label, id) => ({ id, label, value: series[0].values[id] })),
      }]} /> : type === 'bar' ? <BarChart {...cartesian}
        xAxis={[{ scaleType: 'band', data: [...labels] }]} borderRadius={5} /> : <LineChart {...cartesian}
        xAxis={[{ scaleType: 'point', data: [...labels] }]} />}
    </div>
  </MaterialScope>;
}
