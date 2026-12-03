import { useId } from 'react';

type Point = { label: string; value: number };
type StackedPoint = { label: string; values: Record<string, number> };
type Common = { label: string; height?: number; formatY?: (value: number) => string };
type Props = Common & { data: Point[] };
type StackedProps = Common & { data: StackedPoint[]; series: string[] };
const defaultFormat = (value: number) => value.toLocaleString();
const colors = ['var(--chart-1, currentColor)', 'var(--chart-2, currentColor)', 'var(--chart-3, currentColor)', 'var(--chart-4, currentColor)'];

function Chart({ label, height = 240, formatY = defaultFormat, data, series, line = false }: Common & { data: StackedPoint[]; series: string[]; line?: boolean }) {
  const titleId = useId();
  const width = 640, left = 60, right = 15, top = 15, bottom = 45;
  const plotWidth = width - left - right, plotHeight = Math.max(1, height - top - bottom);
  const maximum = Math.max(1, ...data.map(point => series.reduce((sum, key) => sum + Math.max(0, point.values[key] || 0), 0)));
  const slot = plotWidth / Math.max(1, data.length);
  const y = (value: number) => top + plotHeight * (1 - value / maximum);
  return <figure role="figure" aria-labelledby={titleId} className="min-w-0">
    <figcaption id={titleId}>{label}</figcaption>
    {series.length > 1 && <ul className="flex flex-wrap gap-4 text-sm" aria-label={`${label} legend`}>{series.map((key, i) => <li key={key} className="flex items-center gap-1"><span aria-hidden="true" style={{ backgroundColor: colors[i % colors.length], opacity: 1 - (i % 4) * 0.18, width: 12, height: 12, display: 'inline-block' }} />{key}</li>)}</ul>}
    {data.length === 0 ? <p>No data available</p> : <>
      <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} width="100%" style={{ display: 'block', color: 'var(--foreground)' }}>
        {[0, 0.25, 0.5, 0.75, 1].map(fraction => <g key={fraction}>
          <line x1={left} x2={width - right} y1={y(maximum * fraction)} y2={y(maximum * fraction)} stroke="currentColor" opacity="0.2" />
          <text x={left - 6} y={y(maximum * fraction)} textAnchor="end" dominantBaseline="middle" fill="currentColor" fontSize="10">{formatY(maximum * fraction)}</text>
        </g>)}
        {line && <polyline fill="none" stroke={colors[0]} strokeWidth="2" points={data.map((point, i) => `${left + slot * (i + 0.5)},${y(point.values[series[0]] || 0)}`).join(' ')} />}
        {data.map((point, i) => {
          let accumulated = 0;
          return <g key={`${point.label}-${i}`}>
            {series.map((key, j) => {
              const value = Math.max(0, point.values[key] || 0);
              const prior = accumulated; accumulated += value;
              return line ? <circle key={key} cx={left + slot * (i + 0.5)} cy={y(value)} r="3" fill={colors[j % colors.length]}><title>{point.label}: {key}: {formatY(value)}</title></circle> : <rect key={key} x={left + slot * i + slot * 0.15} y={y(accumulated)} width={slot * 0.7} height={plotHeight * value / maximum} fill={colors[j % colors.length]} opacity={1 - (j % 4) * 0.18}><title>{point.label}: {key}: {formatY(value)}</title></rect>;
            })}
            <text x={left + slot * (i + 0.5)} y={height - 12} textAnchor="middle" fill="currentColor" fontSize="9">{point.label}</text>
          </g>;
        })}
      </svg>
      <table className="sr-only"><caption>{label}</caption><thead><tr><th>Bucket</th>{series.map(key => <th key={key}>{key}</th>)}</tr></thead><tbody>{data.map((point, i) => <tr key={`${point.label}-${i}`}><th>{point.label}</th>{series.map(key => <td key={key}>{formatY(point.values[key] || 0)}</td>)}</tr>)}</tbody></table>
    </>}
  </figure>;
}

export function StackedBarChart({ data, series, ...props }: StackedProps) { return <Chart {...props} data={data} series={series} />; }
export function BarChart({ data, ...props }: Props) { return <Chart {...props} data={data.map(point => ({ label: point.label, values: { value: point.value } }))} series={['value']} />; }
export function LineChart({ data, ...props }: Props) { return <Chart {...props} data={data.map(point => ({ label: point.label, values: { value: point.value } }))} series={['value']} line />; }
