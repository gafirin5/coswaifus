import { useId, useMemo } from "react";

export interface SeriesPoint {
  label: string;
  value: number;
}

function smoothPath(points: { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M${points[0].x},${points[0].y}`;
  let path = `M${points[0].x},${points[0].y}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const current = points[i];
    const next = points[i + 1];
    const midX = (current.x + next.x) / 2;
    path += ` C${midX},${current.y} ${midX},${next.y} ${next.x},${next.y}`;
  }
  return path;
}

function formatCompact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.round(value));
}

export function AreaChart({
  data,
  height = 220,
  label = "Views over time",
}: {
  data: SeriesPoint[];
  height?: number;
  label?: string;
}) {
  const gradientId = useId().replace(/:/g, "");
  const width = 720;
  const padding = { top: 16, right: 12, bottom: 26, left: 44 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const max = Math.max(1, ...data.map((point) => point.value));
  const niceMax = Math.ceil(max / 500) * 500 || 1;
  const points = data.map((point, index) => ({
    x: padding.left + (data.length === 1 ? innerW / 2 : (index / (data.length - 1)) * innerW),
    y: padding.top + innerH - (point.value / niceMax) * innerH,
    ...point,
  }));
  const line = smoothPath(points);
  const area = points.length
    ? `${line} L${points[points.length - 1].x},${padding.top + innerH} L${points[0].x},${padding.top + innerH} Z`
    : "";
  const gridLines = [0, 0.25, 0.5, 0.75, 1];

  return (
    <svg
      className="adm-chart"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label}
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={`area-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--brand)" stopOpacity="0.42" />
          <stop offset="100%" stopColor="var(--brand)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={`stroke-${gradientId}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="var(--brand-soft)" />
          <stop offset="100%" stopColor="var(--accent)" />
        </linearGradient>
      </defs>
      {gridLines.map((ratio) => {
        const y = padding.top + innerH * ratio;
        const value = niceMax * (1 - ratio);
        return (
          <g key={ratio}>
            <line
              x1={padding.left}
              x2={width - padding.right}
              y1={y}
              y2={y}
              stroke="rgba(255,255,255,0.06)"
              strokeWidth="1"
            />
            <text x={padding.left - 8} y={y + 4} textAnchor="end" className="adm-chart-axis">
              {formatCompact(value)}
            </text>
          </g>
        );
      })}
      {area ? <path d={area} fill={`url(#area-${gradientId})`} /> : null}
      {line ? (
        <path
          d={line}
          fill="none"
          stroke={`url(#stroke-${gradientId})`}
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      ) : null}
      {points.map((point) => (
        <circle key={point.label} cx={point.x} cy={point.y} r="3" fill="var(--accent)">
          <title>{`${point.label}: ${point.value.toLocaleString("en-US")}`}</title>
        </circle>
      ))}
      {points.map((point, index) => {
        const show = data.length <= 8 || index % Math.ceil(data.length / 7) === 0;
        if (!show) return null;
        return (
          <text
            key={`label-${point.label}`}
            x={point.x}
            y={height - 8}
            textAnchor="middle"
            className="adm-chart-axis"
          >
            {point.label}
          </text>
        );
      })}
    </svg>
  );
}

const SOURCE_COLORS = ["var(--brand)", "var(--accent)", "#34d399", "#fbbf24", "#fb7185"];

export function DonutChart({
  data,
  label = "Traffic sources",
}: {
  data: SeriesPoint[];
  label?: string;
}) {
  const total = data.reduce((sum, point) => sum + point.value, 0) || 1;
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  return (
    <div className="adm-donut-wrap">
      <svg className="adm-donut" viewBox="0 0 140 140" role="img" aria-label={label}>
        <circle cx="70" cy="70" r={radius} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="16" />
        {data.map((point, index) => {
          const fraction = point.value / total;
          const dash = fraction * circumference;
          const segment = (
            <circle
              key={point.label}
              cx="70"
              cy="70"
              r={radius}
              fill="none"
              stroke={SOURCE_COLORS[index % SOURCE_COLORS.length]}
              strokeWidth="16"
              strokeDasharray={`${Math.max(0, dash - 2)} ${circumference - Math.max(0, dash - 2)}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 70 70)"
              strokeLinecap="round"
            >
              <title>{`${point.label}: ${Math.round(fraction * 100)}%`}</title>
            </circle>
          );
          offset += dash;
          return segment;
        })}
        <text x="70" y="66" textAnchor="middle" className="adm-donut-total">
          {formatCompact(total)}
        </text>
        <text x="70" y="84" textAnchor="middle" className="adm-donut-sub">
          sessions
        </text>
      </svg>
      <ul className="adm-legend">
        {data.map((point, index) => (
          <li key={point.label}>
            <span
              className="adm-legend-swatch"
              style={{ background: SOURCE_COLORS[index % SOURCE_COLORS.length] }}
              aria-hidden="true"
            />
            <span className="adm-legend-label">{point.label}</span>
            <span className="adm-legend-value">{Math.round((point.value / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Sparkline({ data }: { data: number[] }) {
  const width = 120;
  const height = 34;
  const max = Math.max(1, ...data);
  const min = Math.min(...data);
  const range = max - min || 1;
  const points = useMemo(
    () =>
      data.map((value, index) => ({
        x: (index / Math.max(1, data.length - 1)) * width,
        y: height - 3 - ((value - min) / range) * (height - 6),
      })),
    [data, height, min, range],
  );
  return (
    <svg className="adm-spark" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <path
        d={smoothPath(points)}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function BarRow({
  label,
  value,
  max,
  caption,
  tone = "brand",
}: {
  label: string;
  value: number;
  max: number;
  caption?: string;
  tone?: string;
}) {
  const pct = max > 0 ? Math.max(2, (value / max) * 100) : 0;
  return (
    <div className="adm-bar-row">
      <span className="adm-bar-label" title={label}>
        {label}
      </span>
      <span className="adm-bar-track">
        <span className={`adm-bar-fill is-${tone}`} style={{ width: `${pct}%` }} />
      </span>
      <span className="adm-bar-value">{caption ?? formatCompact(value)}</span>
    </div>
  );
}
