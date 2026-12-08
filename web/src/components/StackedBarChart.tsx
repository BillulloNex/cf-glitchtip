import { useRef, useState } from "react";
import { compact, full, shortDay } from "../format";

export interface Series {
  key: string;
  label: string;
  color: string;
}

export interface BarDatum {
  day: string;
  values: Record<string, number>;
}

interface Tip {
  index: number;
  left: number;
  width: number;
}

const LABEL_STEP = 4;

export function StackedBarChart({
  series,
  data,
  unit,
  label,
}: {
  series: Series[];
  data: BarDatum[];
  unit: string;
  label: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<Tip | null>(null);

  const totals = data.map((d) => series.reduce((s, x) => s + (d.values[x.key] ?? 0), 0));
  const max = Math.max(0, ...totals);
  const empty = max === 0;

  function show(index: number, el: HTMLElement) {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const w = wrap.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    const width = Math.min(260, w.width);
    const barLeft = b.left - w.left;
    const barRight = b.right - w.left;
    let left = barLeft + b.width / 2 > w.width / 2 ? barLeft - width - 4 : barRight + 4;
    left = Math.max(0, Math.min(left, w.width - width));
    setTip({ index, left, width });
  }

  const tipDay = tip ? data[tip.index] : undefined;
  const tipTotal = tip ? (totals[tip.index] ?? 0) : 0;
  const tipRows = tipDay
    ? series
        .map((s) => ({ ...s, value: tipDay.values[s.key] ?? 0 }))
        .filter((r) => r.value > 0)
        .sort((a, b) => b.value - a.value)
    : [];

  return (
    <div className="chart" ref={wrapRef} onMouseLeave={() => setTip(null)}>
      <div className="chart-axis" aria-hidden="true">
        {data.map((d, i) => {
          const show = (data.length - 1 - i) % LABEL_STEP === 0;
          return (
            <div key={d.day} data-active={tip?.index === i ? "true" : undefined} data-label-hidden={show ? undefined : "true"}>
              <span className="axis-label">{shortDay(d.day)}</span>
            </div>
          );
        })}
      </div>
      <div className="chart-bars" role="list" aria-label={label}>
        {data.map((d, i) => {
          const total = totals[i] ?? 0;
          const h = max > 0 ? (total / max) * 100 : 0;
          return (
            <div
              key={d.day}
              className="chart-bar"
              role="listitem"
              tabIndex={0}
              aria-label={`${d.day}: ${full(total)} ${unit}`}
              data-active={tip?.index === i ? "true" : undefined}
              onMouseEnter={(e) => show(i, e.currentTarget)}
              onFocus={(e) => show(i, e.currentTarget)}
              onBlur={() => setTip(null)}
              onClick={(e) => show(i, e.currentTarget)}
            >
              {total > 0 ? (
                <div className="chart-stack" style={{ height: `${Math.max(h, 0.8)}%` }}>
                  {series.map((s) => {
                    const v = d.values[s.key] ?? 0;
                    if (v <= 0) return null;
                    return <i key={s.key} style={{ flexGrow: v, background: s.color }} />;
                  })}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {empty ? <div className="chart-empty">No {unit} recorded in this period.</div> : null}
      {tip && tipDay ? (
        <div className="chart-tooltip" style={{ left: tip.left, width: tip.width }} role="status">
          <strong>{tipDay.day}</strong>
          <span className="faint">
            {full(tipTotal)} {unit}
          </span>
          {tipRows.length ? <div className="tooltip-divider" /> : null}
          {tipRows.slice(0, 14).map((r) => (
            <p key={r.key}>
              <span className="tooltip-label">
                <i style={{ background: r.color }} />
                <span className="tooltip-name">{r.label}</span>
              </span>
              <b>{compact(r.value)}</b>
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function Legend({ items }: { items: (Series & { total: number })[] }) {
  if (!items.length) return null;
  return (
    <ul className="legend">
      {items.map((s) => (
        <li key={s.key}>
          <i style={{ background: s.color }} />
          <span>{s.label}</span>
          <b>{compact(s.total)}</b>
        </li>
      ))}
    </ul>
  );
}
