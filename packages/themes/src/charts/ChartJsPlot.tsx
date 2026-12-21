import {
  ArcElement, BarController, BarElement, CategoryScale, Chart as ChartJS, DoughnutController, Legend,
  LineController, LineElement, LinearScale, PointElement, Tooltip,
} from 'chart.js';
import type { ChartData, ChartOptions } from 'chart.js';
import { Chart } from 'react-chartjs-2';
import type { ChartRendererProps } from '../contract';

ChartJS.register(ArcElement, BarController, BarElement, CategoryScale, DoughnutController, Legend,
  LineController, LineElement, LinearScale, PointElement, Tooltip);

export type ChartJsColors = { palette: readonly string[]; ink: string; grid: string; surface: string };

export default function ChartJsPlot({ spec, formatValue, colors: { palette, ink, grid, surface } }: Pick<ChartRendererProps, 'spec' | 'formatValue'> & { colors: ChartJsColors }) {
  const { type, labels, series } = spec;
  const pie = type === 'doughnut';
  const color = (index: number) => palette[index % palette.length];
  const data: ChartData<typeof type, number[], string> = {
    labels: [...labels],
    datasets: series.map(({ name, values }, index) => ({
      label: name, data: [...values], backgroundColor: pie ? labels.map((_, i) => color(i)) : color(index),
      borderColor: pie ? surface : color(index), borderWidth: 2, borderRadius: 4,
    })),
  };
  const options: ChartOptions<typeof type> = {
    responsive: true, maintainAspectRatio: false, animation: false,
    plugins: { legend: { position: 'bottom', labels: { color: ink, boxWidth: 10, padding: 14 } },
      ...(formatValue && { tooltip: { callbacks: { label: item => `${pie ? item.label : item.dataset.label}: ${formatValue(series[item.datasetIndex].values[item.dataIndex])}` } } }) },
    ...(!pie && { scales: { x: { grid: { display: false }, ticks: { color: ink, maxRotation: 0 } },
      y: { grid: { color: grid }, ticks: { color: ink, callback: formatValue && (value => formatValue(Number(value))) }, beginAtZero: type === 'bar' } } }),
  };
  return <div className="streaik-chart-plot"><Chart key={type} type={type} data={data} options={options}
    role="img" aria-label={spec.title ?? 'Chart'} /></div>;
}
