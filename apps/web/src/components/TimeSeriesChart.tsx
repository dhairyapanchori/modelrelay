import { EmptyState } from './StateViews.js';

export interface ChartPoint {
  label: string;
  primaryValue: number;
  secondaryValue?: number;
}

export interface TimeSeriesChartProps {
  title: string;
  subtitle?: string;
  points: ChartPoint[];
  primaryLabel: string;
  secondaryLabel?: string;
  unit?: string;
}

export function TimeSeriesChart({
  title,
  subtitle,
  points,
  primaryLabel,
  secondaryLabel,
  unit = '',
}: TimeSeriesChartProps) {
  const width = 560;
  const height = 180;
  const padLeft = 42;
  const padRight = 16;
  const padTop = 16;
  const padBottom = 28;
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;

  if (points.length === 0) {
    return (
      <section className="panel chart-panel">
        <div className="panel-header">
          <div>
            <h2>{title}</h2>
            {subtitle ? <p className="panel-subtitle">{subtitle}</p> : null}
          </div>
        </div>
        <EmptyState
          title="No data in selected range"
          description="Send gateway traffic to populate this chart."
        />
      </section>
    );
  }

  const maxPrimary = Math.max(
    1,
    ...points.map((p) => Math.max(p.primaryValue, p.secondaryValue ?? 0)),
  );
  const stepX = points.length > 1 ? innerW / (points.length - 1) : innerW / 2;

  const primaryCoords = points.map((p, idx) => {
    const x = points.length > 1 ? padLeft + idx * stepX : padLeft + innerW / 2;
    const y = padTop + innerH - (p.primaryValue / maxPrimary) * innerH;
    return { x, y, point: p };
  });

  const primaryPath = primaryCoords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');

  const secondaryCoords = secondaryLabel
    ? points.map((p, idx) => {
        const x = points.length > 1 ? padLeft + idx * stepX : padLeft + innerW / 2;
        const y = padTop + innerH - ((p.secondaryValue ?? 0) / maxPrimary) * innerH;
        return { x, y };
      })
    : [];

  const secondaryPath = secondaryCoords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');

  const firstLabel = points[0]?.label ?? '';
  const lastLabel = points[points.length - 1]?.label ?? '';

  return (
    <section className="panel chart-panel">
      <div className="panel-header">
        <div>
          <h2>{title}</h2>
          {subtitle ? <p className="panel-subtitle">{subtitle}</p> : null}
        </div>
        <div className="chart-legend">
          <span className="legend-item">
            <span className="legend-dot primary" />
            {primaryLabel}
          </span>
          {secondaryLabel ? (
            <span className="legend-item">
              <span className="legend-dot secondary" />
              {secondaryLabel}
            </span>
          ) : null}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${String(width)} ${String(height)}`}
        className="chart-svg"
        role="img"
        aria-label={`${title} chart`}
      >
        <line
          x1={padLeft}
          y1={padTop}
          x2={padLeft}
          y2={padTop + innerH}
          stroke="var(--border-strong)"
          strokeWidth="1"
        />
        <line
          x1={padLeft}
          y1={padTop + innerH}
          x2={width - padRight}
          y2={padTop + innerH}
          stroke="var(--border-strong)"
          strokeWidth="1"
        />
        <text x={padLeft - 6} y={padTop + 10} textAnchor="end" className="chart-axis-text">
          {`${String(Math.round(maxPrimary))}${unit}`}
        </text>
        <text x={padLeft - 6} y={padTop + innerH} textAnchor="end" className="chart-axis-text">
          0
        </text>

        {points.length > 1 ? (
          <path d={primaryPath} fill="none" stroke="var(--accent)" strokeWidth="2.2" />
        ) : null}
        {secondaryLabel && points.length > 1 ? (
          <path
            d={secondaryPath}
            fill="none"
            stroke="var(--status-warn)"
            strokeWidth="2"
            strokeDasharray="4 3"
          />
        ) : null}

        {primaryCoords.map((c, idx) => (
          <circle key={idx} cx={c.x} cy={c.y} r="3.2" fill="var(--accent)">
            <title>{`${c.point.label}: ${String(c.point.primaryValue)}${unit}`}</title>
          </circle>
        ))}

        <text x={padLeft} y={height - 6} textAnchor="start" className="chart-axis-text">
          {firstLabel}
        </text>
        {lastLabel !== firstLabel ? (
          <text x={width - padRight} y={height - 6} textAnchor="end" className="chart-axis-text">
            {lastLabel}
          </text>
        ) : null}
      </svg>
    </section>
  );
}
