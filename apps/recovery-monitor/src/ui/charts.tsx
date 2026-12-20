// Small hand-built SVG charts: thin marks, recessive grid, one y-axis each, hover tooltips.
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';

/** Width of the chart's container in CSS pixels, so text in the SVG stays at its real size. */
function useWidth(ref: RefObject<HTMLDivElement>, fallback = 640): number {
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const set = () => setW(Math.max(260, Math.round(el.getBoundingClientRect().width)));
    set();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

export const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];

function niceTicks(lo: number, hi: number, n = 4): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [];
  if (lo === hi) {
    lo -= 1;
    hi += 1;
  }
  const raw = (hi - lo) / n;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

const fmtTick = (v: number) => (v === 0 ? '0' : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(1) : v.toFixed(2));

interface Tip {
  x: number;
  y: number;
  body: ReactNode;
}

function useTip() {
  const [tip, setTip] = useState<Tip | null>(null);
  const el = tip ? (
    <div className="tip" style={{ left: Math.max(4, tip.x), top: tip.y }}>
      {tip.body}
    </div>
  ) : null;
  return { tip, setTip, el };
}

export interface LinePoint {
  x: number;
  y: number | null;
}

/** Line over time (x = day number) with an optional shaded band and a reference line. */
export function LineChart(props: {
  series: { name: string; points: LinePoint[]; color?: string; dots?: boolean; line?: boolean }[];
  band?: { x: number; lo: number; hi: number }[];
  refY?: number;
  refLabel?: string;
  height?: number;
  unit: string;
  decimals?: number;
  xFmt: (x: number) => string;
  xTicks?: number[];
  marks?: { x: number; label: string }[];
  maxGap?: number;
}) {
  const { series, band, refY, height = 200, unit, decimals = 1, xFmt } = props;
  const wrap = useRef<HTMLDivElement>(null);
  const W = useWidth(wrap), H = height, L = 40, R = 10, T = 10, B = 24;
  const { setTip, el } = useTip();
  const all = series.flatMap((s) => s.points.filter((p) => p.y !== null && Number.isFinite(p.y)));
  const xs = all.map((p) => p.x);
  const ys = [...all.map((p) => p.y as number), ...(band ?? []).flatMap((b) => [b.lo, b.hi]).filter(Number.isFinite), ...(refY !== undefined ? [refY] : [])];
  if (!all.length) return <div className="empty" ref={wrap}>No data in this range.</div>;
  const x0 = Math.min(...xs), x1 = Math.max(...xs, x0 + 1);
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  const pad = (y1 - y0) * 0.08 || 1;
  y0 -= pad;
  y1 += pad;
  const sx = (x: number) => L + ((x - x0) / (x1 - x0)) * (W - L - R);
  const sy = (y: number) => T + (1 - (y - y0) / (y1 - y0)) * (H - T - B);
  const yt = niceTicks(y0, y1);
  const xt = props.xTicks ?? niceTicks(x0, x1, W < 420 ? 3 : 5).filter((x) => x >= x0 && x <= x1);
  const path = (pts: LinePoint[]) => {
    let d = '', pen = false;
    let prevX = -Infinity;
    for (const p of pts) {
      if (p.y === null || !Number.isFinite(p.y) || p.x - prevX > (props.maxGap ?? 3)) pen = false;
      if (p.y === null || !Number.isFinite(p.y)) continue;
      d += `${pen ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`;
      pen = true;
      prevX = p.x;
    }
    return d;
  };
  const bandPath = band && band.length ? `M${band.map((b) => `${sx(b.x).toFixed(1)},${sy(b.hi).toFixed(1)}`).join('L')}L${[...band].reverse().map((b) => `${sx(b.x).toFixed(1)},${sy(b.lo).toFixed(1)}`).join('L')}Z` : '';
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const xv = x0 + ((px - L) / (W - L - R)) * (x1 - x0);
    let best: { x: number; rows: ReactNode[] } | null = null, bd = Infinity;
    for (const x of new Set(xs)) {
      const d = Math.abs(x - xv);
      if (d < bd) {
        bd = d;
        best = { x, rows: [] };
      }
    }
    if (!best) return;
    const rows = series.map((s) => {
      const p = s.points.find((q) => q.x === best!.x);
      return p && p.y !== null && Number.isFinite(p.y) ? (
        <div key={s.name}>
          <i style={{ background: s.color ?? SERIES[0] }} /> {s.name}: <b>{p.y.toFixed(decimals)}</b> {unit}
        </div>
      ) : null;
    });
    const wr = wrap.current!.getBoundingClientRect();
    setTip({ x: Math.min(e.clientX - wr.left + 8, wr.width - 170), y: 0, body: <>
      <div className="tip-h">{xFmt(best.x)}</div>
      {rows}
    </> });
  };
  return (
    <div className="chart" ref={wrap}>
      <svg viewBox={`0 0 ${W} ${H}`} onPointerMove={onMove} onPointerLeave={() => setTip(null)} role="img">
        {yt.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} className="grid" />
            <text x={L - 6} y={sy(v) + 4} className="tick" textAnchor="end">
              {fmtTick(v)}
            </text>
          </g>
        ))}
        {xt.map((v) => (
          <text key={v} x={Math.min(W - R - 24, Math.max(L + 24, sx(v)))} y={H - 6} className="tick" textAnchor="middle">
            {xFmt(v)}
          </text>
        ))}
        {bandPath && <path d={bandPath} className="band" />}
        {refY !== undefined && <line x1={L} x2={W - R} y1={sy(refY)} y2={sy(refY)} className="ref" />}
        {props.marks?.map((m) => (
          <g key={m.x + m.label}>
            <line x1={sx(m.x)} x2={sx(m.x)} y1={T} y2={H - B} className="mark-line" />
          </g>
        ))}
        {series.map((s, i) => (
          <g key={s.name}>
            {!s.dots || s.points.length > 1 ? <path d={s.line === false ? '' : path(s.points)} fill="none" stroke={s.color ?? SERIES[i]} strokeWidth={2} strokeLinejoin="round" /> : null}
            {s.dots &&
              s.points.map((p) =>
                p.y !== null && Number.isFinite(p.y) ? <circle key={p.x} cx={sx(p.x)} cy={sy(p.y)} r={3} fill={s.color ?? SERIES[i]} stroke="var(--surface)" strokeWidth={1.5} /> : null,
              )}
          </g>
        ))}
      </svg>
      {el}
    </div>
  );
}

/** Response curve: mean deviation (with 95% CI) by day k relative to the session, one series per class. */
export function TrajChart(props: {
  rows: { cls: string; k: number; mean: number; lo: number; hi: number; n: number }[];
  classes: string[];
  unit: string;
  decimals: number;
  swc?: number;
  xLabel: (k: number) => string;
}) {
  const { rows, classes, unit, decimals, swc } = props;
  const wrap = useRef<HTMLDivElement>(null);
  const W = useWidth(wrap), H = 230, L = 44, R = 10, T = 10, B = 28;
  const { setTip, el } = useTip();
  const ks = [...new Set(rows.map((r) => r.k))].filter(Number.isInteger).sort((a, b) => a - b);
  const vis = rows.filter((r) => Number.isInteger(r.k) && classes.includes(r.cls) && Number.isFinite(r.mean));
  if (!vis.length) return <div className="empty" ref={wrap}>Not enough sessions to draw a response curve.</div>;
  let y0 = Math.min(0, ...vis.map((r) => (Number.isFinite(r.lo) ? r.lo : r.mean)), swc ? -swc : 0);
  let y1 = Math.max(0, ...vis.map((r) => (Number.isFinite(r.hi) ? r.hi : r.mean)), swc ?? 0);
  const pad = (y1 - y0) * 0.08 || 1;
  y0 -= pad;
  y1 += pad;
  const k0 = ks[0], k1 = ks[ks.length - 1];
  const sx = (k: number) => L + ((k - k0 + 0.5) / (k1 - k0 + 1)) * (W - L - R);
  const sy = (y: number) => T + (1 - (y - y0) / (y1 - y0)) * (H - T - B);
  const off = (ci: number) => (ci - (classes.length - 1) / 2) * Math.min(9, (W - L - R) / (k1 - k0 + 1) / (classes.length + 1));
  return (
    <div className="chart" ref={wrap}>
      <svg viewBox={`0 0 ${W} ${H}`} onPointerLeave={() => setTip(null)} role="img">
        {niceTicks(y0, y1).map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} className="grid" />
            <text x={L - 6} y={sy(v) + 4} className="tick" textAnchor="end">
              {v > 0 ? '+' : ''}
              {fmtTick(v)}
            </text>
          </g>
        ))}
        {swc ? <rect x={L} width={W - L - R} y={sy(swc)} height={sy(-swc) - sy(swc)} className="band" /> : null}
        <line x1={L} x2={W - R} y1={sy(0)} y2={sy(0)} className="ref" />
        {ks.includes(0) && <line x1={sx(0)} x2={sx(0)} y1={T} y2={H - B} className="mark-line" />}
        {ks.map((k) => (
          <text key={k} x={sx(k)} y={H - 8} className="tick" textAnchor="middle">
            {W < 420 ? props.xLabel(k).replace(/^(night|day) /, '').replace('day of', '0') : props.xLabel(k)}
          </text>
        ))}
        {classes.map((cls, ci) => {
          const pts = vis.filter((r) => r.cls === cls).sort((a, b) => a.k - b.k);
          const color = SERIES[ci % SERIES.length];
          return (
            <g key={cls}>
              <path d={pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.k) + off(ci)},${sy(p.mean)}`).join('')} fill="none" stroke={color} strokeWidth={2} opacity={0.55} />
              {pts.map((p) => (
                <g
                  key={p.k}
                  onPointerEnter={(e) => {
                    const wr = wrap.current!.getBoundingClientRect();
                    setTip({
                      x: Math.min(e.clientX - wr.left + 8, wr.width - 190),
                      y: 0,
                      body: (
                        <>
                          <div className="tip-h">
                            {cls} · {props.xLabel(p.k)}
                          </div>
                          <div>
                            mean <b>{p.mean >= 0 ? '+' : ''}{p.mean.toFixed(decimals)}</b> {unit}
                          </div>
                          <div>
                            95% CI {p.lo.toFixed(decimals)} to {p.hi.toFixed(decimals)}
                          </div>
                          <div>n = {p.n} sessions</div>
                        </>
                      ),
                    });
                  }}
                >
                  <rect x={sx(p.k) + off(ci) - 8} width={16} y={T} height={H - T - B} fill="transparent" />
                  {Number.isFinite(p.lo) && <line x1={sx(p.k) + off(ci)} x2={sx(p.k) + off(ci)} y1={sy(p.lo)} y2={sy(p.hi)} stroke={color} strokeWidth={2} />}
                  <circle cx={sx(p.k) + off(ci)} cy={sy(p.mean)} r={4.5} fill={color} stroke="var(--surface)" strokeWidth={2} />
                </g>
              ))}
            </g>
          );
        })}
      </svg>
      {el}
    </div>
  );
}

/** Vertical bars by category (weeks, months). */
export function Bars(props: {
  data: { label: string; value: number; sub?: string }[];
  unit: string;
  decimals?: number;
  height?: number;
  color?: string;
  every?: number;
  labelFmt?: (label: string) => string;
}) {
  const { data, unit, decimals = 0, height = 180, color = 'var(--s1)' } = props;
  const wrap = useRef<HTMLDivElement>(null);
  const W = useWidth(wrap), H = height, L = 40, R = 6, T = 10, B = 24;
  const every = props.every ?? Math.max(1, Math.ceil(data.length / Math.max(3, Math.floor((W - L) / 60))));
  const { setTip, el } = useTip();
  const max = useMemo(() => Math.max(1, ...data.map((d) => (Number.isFinite(d.value) ? d.value : 0))), [data]);
  let ticks = niceTicks(0, max);
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : max;
  if (ticks[ticks.length - 1] < max) ticks = [...ticks, +(ticks[ticks.length - 1] + step).toFixed(10)];
  const top = ticks[ticks.length - 1] || max;
  const bw = (W - L - R) / data.length;
  const sy = (y: number) => T + (1 - y / top) * (H - T - B);
  return (
    <div className="chart" ref={wrap}>
      <svg viewBox={`0 0 ${W} ${H}`} onPointerLeave={() => setTip(null)} role="img">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} className="grid" />
            <text x={L - 6} y={sy(v) + 4} className="tick" textAnchor="end">
              {fmtTick(v)}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const v = Number.isFinite(d.value) ? d.value : 0;
          const x = L + i * bw + 1, w = Math.max(1, bw - 2), y = sy(v), h = Math.max(0, sy(0) - y);
          const r = Math.min(4, w / 2, h);
          return (
            <g
              key={d.label}
              onPointerEnter={(e) => {
                const wr = wrap.current!.getBoundingClientRect();
                setTip({ x: Math.min(e.clientX - wr.left + 8, wr.width - 170), y: 0, body: <>
                  <div className="tip-h">{d.label}</div>
                  <div>
                    <b>{v.toFixed(decimals)}</b> {unit}
                  </div>
                  {d.sub && <div>{d.sub}</div>}
                </> });
              }}
            >
              <rect x={L + i * bw} width={bw} y={T} height={H - T - B} fill="transparent" />
              {h > 0 && <path d={`M${x},${sy(0)}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${sy(0)}Z`} fill={color} />}
              {i % every === 0 && (
                <text x={x + w / 2} y={H - 6} className="tick" textAnchor="middle">
                  {props.labelFmt ? props.labelFmt(d.label) : d.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {el}
    </div>
  );
}

/** Tiny line of recent values with the baseline as a dashed line. */
export function Spark(props: { values: (number | null)[]; base?: number; color?: string }) {
  const W = 120, H = 30;
  const v = props.values.map((x) => (x === null || !Number.isFinite(x) ? null : x));
  const ys = [...(v.filter((x) => x !== null) as number[]), ...(props.base !== undefined && Number.isFinite(props.base) ? [props.base] : [])];
  if (ys.length < 2) return <svg width={W} height={H} />;
  const lo = Math.min(...ys), hi = Math.max(...ys) || lo + 1;
  const sx = (i: number) => 2 + (i / (v.length - 1)) * (W - 4);
  const sy = (y: number) => 3 + (1 - (y - lo) / (hi - lo || 1)) * (H - 6);
  let d = '', pen = false;
  v.forEach((y, i) => {
    if (y === null) {
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(y).toFixed(1)}`;
    pen = true;
  });
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="spark" aria-hidden>
      {props.base !== undefined && Number.isFinite(props.base) && <line x1={0} x2={W} y1={sy(props.base)} y2={sy(props.base)} className="ref" />}
      <path d={d} fill="none" stroke={props.color ?? 'var(--s1)'} strokeWidth={1.75} />
    </svg>
  );
}

export function Legend(props: { items: { name: string; color: string }[] }) {
  return (
    <div className="legend">
      {props.items.map((i) => (
        <span key={i.name}>
          <i style={{ background: i.color }} />
          {i.name}
        </span>
      ))}
    </div>
  );
}
