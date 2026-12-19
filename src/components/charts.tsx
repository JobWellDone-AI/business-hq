// Hand-rolled single-series charts following the dataviz mark specs:
// 2px lines, <=24px bars with 4px rounded data-ends (square baseline),
// hairline gridlines, text in ink tokens (never the series color),
// hover tooltips, no legend (single series — the title names it).
import { useState } from "react";

const SERIES = "#059669"; // emerald-600, validated >=3:1 on white
const GRID = "#e2e8f0"; // slate-200 hairline
const MUTED = "#94a3b8"; // slate-400 axis text

export function niceMax(n: number): number {
  if (n <= 5) return 5;
  const pow = 10 ** Math.floor(Math.log10(n));
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (n <= m * pow) return m * pow;
  }
  return 10 * pow;
}

/** Horizontal bars: category label left, value at the bar tip. */
export function HBarChart({
  data,
}: {
  data: { label: string; value: number }[];
}) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="space-y-1.5">
      {data.map((d) => (
        <div key={d.label} className="group flex items-center gap-2 text-xs">
          <span className="w-36 shrink-0 truncate text-right text-slate-500">
            {d.label}
          </span>
          <div className="relative h-4 flex-1">
            <div
              className="absolute inset-y-0 left-0 rounded-r group-hover:opacity-80"
              style={{
                width: `${(d.value / max) * 100}%`,
                minWidth: d.value > 0 ? "3px" : "0",
                background: SERIES,
              }}
            />
            <span
              className="absolute top-1/2 -translate-y-1/2 pl-1.5 font-medium text-slate-700"
              style={{ left: `${(d.value / max) * 100}%` }}
            >
              {d.value}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

interface DayPoint {
  date: string; // yyyy-mm-dd
  value: number;
}

const shortDate = (d: string) =>
  new Date(d + "T00:00:00").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });

/** Columns by day: <=24px wide, rounded caps, hover tooltip, max labeled. */
export function ColumnChart({ data, height = 128 }: { data: DayPoint[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = niceMax(Math.max(1, ...data.map((d) => d.value)));
  const maxIdx = data.reduce(
    (best, d, i) => (d.value > data[best].value ? i : best),
    0
  );
  return (
    <div>
      <div
        className="relative flex items-end gap-[2px] border-b"
        style={{ height, borderColor: GRID }}
      >
        {/* midline hairline */}
        <div
          className="pointer-events-none absolute inset-x-0"
          style={{ top: "50%", borderTop: `1px solid ${GRID}` }}
        />
        <span
          className="pointer-events-none absolute -top-2 right-0 text-[10px]"
          style={{ color: MUTED }}
        >
          {max}
        </span>
        {data.map((d, i) => (
          <div
            key={d.date}
            className="relative flex h-full flex-1 items-end justify-center"
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
          >
            <div
              className="w-full rounded-t"
              style={{
                maxWidth: 24,
                height: `${(d.value / max) * 100}%`,
                minHeight: d.value > 0 ? 3 : 0,
                background: SERIES,
                opacity: hover === null || hover === i ? 1 : 0.45,
              }}
            />
            {(hover === i || (hover === null && i === maxIdx && d.value > 0)) && (
              <div className="pointer-events-none absolute -top-1 left-1/2 z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-white">
                {d.value} · {shortDate(d.date)}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px]" style={{ color: MUTED }}>
        <span>{shortDate(data[0].date)}</span>
        <span>{shortDate(data[data.length - 1].date)}</span>
      </div>
    </div>
  );
}

/** Line by day: 2px round-capped line, 10% area wash, end-dot with surface
 *  ring, nearest-point crosshair tooltip. */
export function LineChart({ data, height = 128 }: { data: DayPoint[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 560;
  const H = 140;
  const PAD_TOP = 12;
  const max = niceMax(Math.max(1, ...data.map((d) => d.value)));
  const x = (i: number) => (i / Math.max(1, data.length - 1)) * W;
  const y = (v: number) => PAD_TOP + (1 - v / max) * (H - PAD_TOP - 1);
  const pts = data.map((d, i) => `${x(i)},${y(d.value)}`).join(" ");
  const area = `0,${H} ${pts} ${W},${H}`;
  const last = data.length - 1;

  function onMove(e: React.MouseEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.round((px / W) * (data.length - 1));
    setHover(Math.max(0, Math.min(data.length - 1, i)));
  }

  const active = hover ?? last;

  return (
    <div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        style={{ height }}
        preserveAspectRatio="none"
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        {/* hairline grid: midline + baseline */}
        <line x1="0" x2={W} y1={y(max / 2)} y2={y(max / 2)} stroke={GRID} strokeWidth="1" />
        <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} stroke={GRID} strokeWidth="1" />
        <polygon points={area} fill={SERIES} opacity="0.1" />
        {hover !== null && (
          <line
            x1={x(hover)}
            x2={x(hover)}
            y1={PAD_TOP}
            y2={H}
            stroke={MUTED}
            strokeWidth="1"
          />
        )}
        <polyline
          points={pts}
          fill="none"
          stroke={SERIES}
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
        {/* end/active dot: >=8px with 2px surface ring */}
        <circle cx={x(active)} cy={y(data[active].value)} r="6" fill="#ffffff" />
        <circle cx={x(active)} cy={y(data[active].value)} r="4" fill={SERIES} />
      </svg>
      <div className="mt-1 flex items-baseline justify-between text-[10px]" style={{ color: MUTED }}>
        <span>{shortDate(data[0].date)}</span>
        <span className="font-medium text-slate-600">
          {data[active].value} · {shortDate(data[active].date)}
        </span>
        <span>{shortDate(data[last].date)}</span>
      </div>
    </div>
  );
}
