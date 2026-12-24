// Hand-built SVG charts. Conventions: one y-axis with its unit named top-left, recessive grid, thin marks,
// at most three colours plus grey per chart, values shown in a readout line above the plot (touch and drag, mouse hover
// or arrow keys move a snapping cursor: useScrub) so nothing covers the data, an aria-label summary, and a "Show as table" alternative.
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';

function useWidth(ref: RefObject<HTMLElement>, fallback = 640): number {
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
/** Drop ticks that would sit closer than `minPx` to the previous kept one. */
function thinTicks(ticks: number[], sx: (v: number) => number, minPx: number): number[] {
  const out: number[] = [];
  for (const t of ticks) if (!out.length || sx(t) - sx(out[out.length - 1]) >= minPx) out.push(t);
  return out;
}
const tick = (v: number) => (v === 0 ? '0' : Math.abs(v) >= 10 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(1).replace(/\.0$/, '') : v.toFixed(2));
const sgnTick = (v: number) => (v > 0 ? '+' : v < 0 ? '−' : '') + tick(Math.abs(v));

/**
 * The scrubber shared by every bar and line chart: touch and drag (or move the mouse) across the plot and a cursor
 * snaps to the nearest bar or point; left and right arrow keys step through them when the chart has focus (Home and End
 * jump to the ends, Escape clears). Vertical swipes still scroll the page (touch-action: pan-y). After a touch the
 * cursor stays on the last bar until the next touch, so the value can be read.
 */
export function useScrub(n: number, pxOf: (i: number) => number, W: number) {
  const [active, setActive] = useState<number | null>(null);
  const dragging = useRef(false);
  const nearest = (clientX: number, el: Element) => {
    const r = el.getBoundingClientRect();
    const px = ((clientX - r.left) / Math.max(1, r.width)) * W;
    let best = -1, bd = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(pxOf(i) - px);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    return best < 0 ? null : best;
  };
  const props = {
    tabIndex: 0,
    style: { touchAction: 'pan-y' as const, cursor: 'crosshair' },
    onPointerDown: (e: React.PointerEvent<SVGSVGElement>) => {
      dragging.current = true;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* capture is best effort */
      }
      setActive(nearest(e.clientX, e.currentTarget));
    },
    onPointerMove: (e: React.PointerEvent<SVGSVGElement>) => {
      if (dragging.current || e.pointerType === 'mouse') setActive(nearest(e.clientX, e.currentTarget));
    },
    onPointerUp: () => {
      dragging.current = false;
    },
    onPointerCancel: () => {
      dragging.current = false;
    },
    onPointerLeave: (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.pointerType === 'mouse' && !dragging.current) setActive(null);
    },
    onKeyDown: (e: React.KeyboardEvent<SVGSVGElement>) => {
      if (!n) return;
      const k = e.key;
      if (k === 'ArrowRight' || k === 'ArrowLeft' || k === 'Home' || k === 'End') {
        e.preventDefault();
        setActive((a) => (k === 'Home' ? 0 : k === 'End' ? n - 1 : a === null ? (k === 'ArrowRight' ? 0 : n - 1) : Math.max(0, Math.min(n - 1, a + (k === 'ArrowRight' ? 1 : -1)))));
      } else if (k === 'Escape') setActive(null);
    },
  };
  return { active: active !== null && active < n ? active : null, props };
}

const SCRUB_HINT = 'Touch and drag for values';

/** Frame shared by every chart: unit caption, readout line, plot, "Show as table". */
function Frame(props: { unit: string; readout: ReactNode; children: ReactNode; table?: { head: string[]; rows: (string | number)[][] }; wrapRef: RefObject<HTMLDivElement> }) {
  const [showTable, setShowTable] = useState(false);
  return (
    <div className="chart" ref={props.wrapRef}>
      <div className="chart-top">
        <span className="chart-unit">{props.unit}</span>
        <span className="chart-readout" aria-live="polite">
          {props.readout}
        </span>
      </div>
      {props.children}
      {props.table && (
        <>
          <button className="textbtn small" onClick={() => setShowTable(!showTable)} aria-expanded={showTable}>
            {showTable ? 'Hide table' : 'Show as table'}
          </button>
          {showTable && (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    {props.table.head.map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {props.table.rows.map((r, i) => (
                    <tr key={i}>
                      {r.map((c, j) => (
                        <td key={j} className={j ? 'num' : ''}>
                          {c}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export interface Pt {
  x: number; // day number (or month mid-day)
  y: number | null;
}
export interface Series {
  name: string;
  points: Pt[];
  color?: string;
  style?: 'line' | 'dots' | 'faint-dots' | 'line-dots';
  maxGap?: number;
  r?: number; // dot radius (default 3; faint dots 2)
}

/** Time series: lines and/or dots, labelled reference lines, a neutral band, a rug of session ticks. */
export function TimeChart(props: {
  series: Series[];
  refs?: { y: number; label: string }[];
  band?: { lo: number; hi: number; label?: string };
  rug?: { x: number; color: string }[];
  unit: string;
  decimals?: number;
  height?: number;
  xTickFmt: (x: number, first: boolean) => string;
  xTipFmt: (x: number) => string;
  ariaLabel: string;
  yCover?: [number, number]; // keep at least this range visible
  highlightX?: number;
  defaultReadout?: ReactNode;
  xTicks?: number[];
  yFmt?: (v: number) => string; // tick and readout format (e.g. pace as m:ss)
  invert?: boolean; // larger values lower (pace: faster is higher)
  /** faint vertical bands (e.g. luteal days), x in the chart's units */
  bands?: { x0: number; x1: number; color: string }[];
}) {
  const { series, decimals = 1 } = props;
  const wrap = useRef<HTMLDivElement>(null);
  const W = useWidth(wrap), H = props.height ?? (W >= 700 ? 220 : 180), L = 36, R = 12, T = 8, B = 22;
  const all = series.flatMap((s) => s.points.filter((p) => p.y !== null && Number.isFinite(p.y)));
  // every x the series name, with or without a value: a slot without one is a gap the cursor can still land on
  const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))].sort((a, b) => a - b);
  const x0 = xs[0] ?? 0, x1 = Math.max(xs[xs.length - 1] ?? 1, x0 + 1);
  // the y domain covers every value drawn (and the references), so no point sits outside the plot
  const ys = [...all.map((p) => p.y as number), ...(props.refs ?? []).map((r) => r.y), ...(props.band ? [props.band.lo, props.band.hi] : []), ...(props.yCover ?? [])].filter(Number.isFinite);
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  const pad = (y1 - y0) * 0.08 || 1;
  y0 -= pad;
  y1 += pad;
  const sx = (x: number) => L + ((x - x0) / (x1 - x0)) * (W - L - R);
  const sy = (y: number) => T + (props.invert ? (y - y0) / (y1 - y0) : 1 - (y - y0) / (y1 - y0)) * (H - T - B);
  const { active, props: scrub } = useScrub(xs.length, (i) => sx(xs[i]), W);
  const yf = props.yFmt ?? ((v: number) => v.toFixed(decimals));
  if (!all.length)
    return (
      <div className="chart-empty" ref={wrap}>
        No data in this range yet.
      </div>
    );
  const yt = niceTicks(y0, y1, 4);
  const xt = thinTicks((props.xTicks ?? niceTicks(x0, x1, W < 420 ? 3 : 5)).filter((x) => x >= x0 && x <= x1), sx, 44);
  /** The solid line, and a dashed connector across each gap (a missing value, or more than maxGap between points), so
   * a break is shown on purpose rather than as a line that simply stops. */
  const path = (s: Series) => {
    let d = '', gap = '', pen = false, prev: Pt | null = null;
    for (const p of [...s.points].sort((a, b) => a.x - b.x)) {
      if (p.y === null || !Number.isFinite(p.y)) {
        pen = false;
        continue;
      }
      if (prev && p.x - prev.x > (s.maxGap ?? 3)) pen = false;
      if (!pen && prev) gap += `M${sx(prev.x).toFixed(1)},${sy(prev.y as number).toFixed(1)}L${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`;
      d += `${pen ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`;
      pen = true;
      prev = p;
    }
    return { d, gap };
  };
  const paths = series.map(path);
  const hasGaps = paths.some((p) => p.gap) || xs.some((x) => series.every((s) => !s.points.some((q) => q.x === x && q.y !== null && Number.isFinite(q.y))));
  const ax = active !== null ? xs[active] : null;
  const valAt = (s: Series, x: number) => {
    const p = s.points.find((q) => q.x === x);
    return p && p.y !== null && Number.isFinite(p.y) ? p.y : null;
  };
  const readout =
    ax !== null ? (
      <>
        <b>{props.xTipFmt(ax)}</b>
        {series.every((s) => valAt(s, ax) === null) ? (
          <span className="muted"> · no data</span>
        ) : (
          series.map((s) => {
            const v = valAt(s, ax);
            return v !== null ? (
              <span key={s.name}>
                {' '}
                · {s.name} <b>{yf(v)}</b>
              </span>
            ) : null;
          })
        )}
      </>
    ) : (
      props.defaultReadout ?? <span className="muted">{SCRUB_HINT}</span>
    );
  const table = {
    head: ['Date', ...series.map((s) => s.name)],
    rows: xs.map((x) => [props.xTipFmt(x), ...series.map((s) => {
      const p = s.points.find((q) => q.x === x);
      return p && p.y !== null && Number.isFinite(p.y) ? yf(p.y) : '';
    })]),
  };
  return (
    <Frame unit={props.unit} readout={readout} table={table} wrapRef={wrap}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={props.ariaLabel} {...scrub}>
        {(props.bands ?? [])
          .filter((b) => b.x1 >= x0 && b.x0 <= x1)
          .map((b, i) => (
            <rect key={`vb${i}`} x={sx(Math.max(x0, b.x0))} width={Math.max(1, sx(Math.min(x1, b.x1)) - sx(Math.max(x0, b.x0)))} y={T} height={H - T - B} fill={b.color} opacity={0.12} />
          ))}
        {props.band && <rect x={L} width={W - L - R} y={sy(props.band.hi)} height={Math.max(0, sy(props.band.lo) - sy(props.band.hi))} className="band" />}
        {props.band?.label && (
          <text x={W - R - 2} y={sy(props.band.hi) - 4} className="ref-label" textAnchor="end">
            {props.band.label}
          </text>
        )}
        {yt.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} className="grid" />
            <text x={L - 6} y={sy(v) + 4} className="tick" textAnchor="end">
              {props.yFmt ? props.yFmt(v) : tick(v)}
            </text>
          </g>
        ))}
        {xt.map((v, i) => (
          <text key={v} x={Math.min(W - R - 18, Math.max(L + 18, sx(v)))} y={H - 5} className="tick" textAnchor="middle">
            {props.xTickFmt(v, i === 0)}
          </text>
        ))}
        {props.highlightX !== undefined && <line x1={sx(props.highlightX)} x2={sx(props.highlightX)} y1={T} y2={H - B} className="today-line" />}
        {(props.refs ?? []).map((r) => (
          <g key={r.label}>
            <line x1={L} x2={W - R} y1={sy(r.y)} y2={sy(r.y)} className="ref" />
            <text x={W - R - 2} y={sy(r.y) - 4} className="ref-label" textAnchor="end">
              {r.label}
            </text>
          </g>
        ))}
        {series.map((s, i) => {
          const color = s.color ?? 'var(--s1)';
          const st = s.style ?? 'line';
          return (
            <g key={s.name + i}>
              {(st === 'line' || st === 'line-dots') && paths[i].gap && <path d={paths[i].gap} fill="none" stroke={color} strokeWidth={1.5} strokeDasharray="2 4" strokeLinecap="round" opacity={0.55} className="gap-line" />}
              {(st === 'line' || st === 'line-dots') && <path d={paths[i].d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />}
              {st !== 'line' &&
                s.points.map((p) =>
                  p.y !== null && Number.isFinite(p.y) ? (
                    <circle key={p.x} cx={sx(p.x)} cy={sy(p.y)} r={s.r ?? (st === 'faint-dots' ? 2 : 3)} fill={color} opacity={st === 'faint-dots' ? 0.45 : 1} stroke={st === 'faint-dots' ? 'none' : 'var(--surface)'} strokeWidth={1.5} />
                  ) : null,
                )}
            </g>
          );
        })}
        {(props.rug ?? []).map((r, i) => (
          <line key={i} x1={sx(r.x)} x2={sx(r.x)} y1={H - B - 6} y2={H - B} stroke={r.color} strokeWidth={2} strokeLinecap="round" />
        ))}
        {ax !== null && (
          <g className="active">
            <line x1={sx(ax)} x2={sx(ax)} y1={T} y2={H - B} className="crosshair" />
            {series.map((s, i) => {
              const v = valAt(s, ax);
              return v !== null ? <circle key={i} cx={sx(ax)} cy={sy(v)} r={4.5} fill={s.color ?? 'var(--s1)'} stroke="var(--surface)" strokeWidth={2} /> : null;
            })}
          </g>
        )}
      </svg>
      {hasGaps && <div className="chart-caption">Dotted line: no data in between.</div>}
    </Frame>
  );
}

/** Response after a session: one session type in colour, easy sessions as a grey dashed comparison. */
export function ResponseChart(props: {
  rows: { cls: string; k: number; mean: number; lo: number; hi: number; n: number }[];
  cls: string;
  color: string;
  compare?: string;
  unit: string;
  decimals: number;
  band?: number;
  xLabel: (k: number, narrow: boolean) => string;
  xCaption: string;
  ariaLabel: string;
}) {
  const { rows, cls, compare, decimals } = props;
  const wrap = useRef<HTMLDivElement>(null);
  const W = useWidth(wrap), H = W >= 700 ? 240 : 200, L = 40, R = 12, T = 10, B = 26;
  const main = rows.filter((r) => r.cls === cls && Number.isInteger(r.k) && Number.isFinite(r.mean)).sort((a, b) => a.k - b.k);
  const cmp = compare ? rows.filter((r) => r.cls === compare && Number.isInteger(r.k) && Number.isFinite(r.mean)).sort((a, b) => a.k - b.k) : [];
  const ks = [...new Set(rows.filter((r) => Number.isInteger(r.k)).map((r) => r.k))].sort((a, b) => a - b);
  const k0 = ks[0] ?? 0, k1 = ks[ks.length - 1] ?? 1;
  const sx = (k: number) => L + ((k - k0 + 0.5) / (k1 - k0 + 1)) * (W - L - R);
  const { active, props: scrub } = useScrub(ks.length, (i) => sx(ks[i]), W);
  const vals = [...main, ...cmp].flatMap((r) => [Number.isFinite(r.lo) ? r.lo : r.mean, Number.isFinite(r.hi) ? r.hi : r.mean]);
  if (!main.length)
    return (
      <div className="chart-empty" ref={wrap}>
        Not enough of these sessions yet to draw a curve.
      </div>
    );
  let y0 = Math.min(0, ...vals, -(props.band ?? 0)), y1 = Math.max(0, ...vals, props.band ?? 0);
  const pad = (y1 - y0) * 0.1 || 1;
  y0 -= pad;
  y1 += pad;
  const sy = (y: number) => T + (1 - (y - y0) / (y1 - y0)) * (H - T - B);
  const narrow = W < 420;
  const off = Math.min(7, (W - L - R) / (k1 - k0 + 1) / 5);
  const ak = active !== null ? ks[active] : null;
  const pick = (arr: typeof main, k: number | null) => (k === null ? undefined : arr.find((r) => r.k === k));
  const sg = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(decimals)}`;
  const fmtR = (r?: (typeof main)[number]) => (r ? `${sg(r.mean)} (${sg(r.lo)} to ${sg(r.hi)}), ${r.n} sessions` : 'no data');
  const readout =
    ak !== null ? (
      <>
        <b>{props.xLabel(ak, false)}</b> · {fmtR(pick(main, ak))}
        {compare && (
          <span className="muted">
            {' '}
            · easy {pick(cmp, ak) ? sg(pick(cmp, ak)!.mean) : '—'}
          </span>
        )}
      </>
    ) : (
      <span className="muted">Dots: average change. Bars: 95% range. Drag across for values.</span>
    );
  const table = {
    head: ['Day', cls, ...(compare ? [compare] : [])],
    rows: ks.map((k) => [props.xLabel(k, false), fmtR(pick(main, k)), ...(compare ? [fmtR(pick(cmp, k))] : [])]),
  };
  return (
    <Frame unit={props.unit} readout={readout} table={table} wrapRef={wrap}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={props.ariaLabel} {...scrub}>
        {ak !== null && <line x1={sx(ak)} x2={sx(ak)} y1={T} y2={H - B} className="crosshair" />}
        {props.band ? <rect x={L} width={W - L - R} y={sy(props.band)} height={sy(-props.band) - sy(props.band)} className="band" /> : null}
        {props.band ? (
          <text x={W - R - 2} y={sy(-props.band) + 13} className="ref-label" textAnchor="end">
            normal ±{props.band.toFixed(decimals)}
          </text>
        ) : null}
        {niceTicks(y0, y1, 4).map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} className="grid" />
            <text x={L - 6} y={sy(v) + 4} className="tick" textAnchor="end">
              {sgnTick(v)}
            </text>
          </g>
        ))}
        <line x1={L} x2={W - R} y1={sy(0)} y2={sy(0)} className="axis" />
        {ks.includes(0) && <rect x={sx(0) - (W - L - R) / (k1 - k0 + 1) / 2} width={(W - L - R) / (k1 - k0 + 1)} y={T} height={H - T - B} className="session-col" />}
        {ks.map((k) => (
          <text key={k} x={sx(k)} y={H - 8} className={`tick${k === 0 ? ' strong' : ''}`} textAnchor="middle">
            {props.xLabel(k, narrow)}
          </text>
        ))}
        {cmp.length > 0 && (
          <g>
            <path d={cmp.map((p, i) => `${i ? 'L' : 'M'}${sx(p.k) + off},${sy(p.mean)}`).join('')} fill="none" stroke="var(--cls-easy)" strokeWidth={1.5} strokeDasharray="4 3" />
            {cmp.map((p) => (
              <g key={p.k}>
                {Number.isFinite(p.lo) && <line x1={sx(p.k) + off} x2={sx(p.k) + off} y1={sy(p.lo)} y2={sy(p.hi)} stroke="var(--cls-easy)" strokeWidth={1.5} opacity={0.7} />}
                <circle cx={sx(p.k) + off} cy={sy(p.mean)} r={3} fill="var(--surface)" stroke="var(--cls-easy)" strokeWidth={1.5} />
              </g>
            ))}
          </g>
        )}
        <path d={main.map((p, i) => `${i ? 'L' : 'M'}${sx(p.k) - (cmp.length ? off : 0)},${sy(p.mean)}`).join('')} fill="none" stroke={props.color} strokeWidth={2} opacity={0.6} />
        {main.map((p) => {
          const x = sx(p.k) - (cmp.length ? off : 0);
          return (
            <g key={p.k}>
              {Number.isFinite(p.lo) && <line x1={x} x2={x} y1={sy(p.lo)} y2={sy(p.hi)} stroke={props.color} strokeWidth={2} strokeLinecap="round" />}
              <circle cx={x} cy={sy(p.mean)} r={ak === p.k ? 6 : 4.5} fill={props.color} stroke="var(--surface)" strokeWidth={2} />
            </g>
          );
        })}
      </svg>
      <div className="chart-caption">{props.xCaption}</div>
    </Frame>
  );
}

/** Weekly bars with the current week highlighted and the active bar emphasised. */
export function Bars(props: {
  data: { x: string; value: number; sub?: string }[];
  unit: string;
  color?: string;
  xTickFmt: (x: string, first: boolean) => string;
  xTipFmt: (x: string) => string;
  highlight?: string;
  ariaLabel: string;
  decimals?: number;
}) {
  const { data, decimals = 0, color = 'var(--s1)' } = props;
  const wrap = useRef<HTMLDivElement>(null);
  const W = useWidth(wrap), H = W >= 700 ? 200 : 170, L = 36, R = 8, T = 8, B = 22;
  const bw = (W - L - R) / Math.max(1, data.length);
  const sxI = (i: number) => L + i * bw + bw / 2;
  const { active, props: scrub } = useScrub(data.length, sxI, W);
  const max = useMemo(() => Math.max(1, ...data.map((d) => (Number.isFinite(d.value) ? d.value : 0))), [data]);
  let ticks = niceTicks(0, max, 4);
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : max;
  if (ticks[ticks.length - 1] < max) ticks = [...ticks, +(ticks[ticks.length - 1] + step).toFixed(10)];
  const top = ticks[ticks.length - 1] || max;
  const sy = (y: number) => T + (1 - y / top) * (H - T - B);
  const labelled = new Set<number>();
  let lastX = -Infinity;
  data.forEach((d, i) => {
    const t = props.xTickFmt(d.x, labelled.size === 0);
    if (!t) return;
    const x = L + i * bw + bw / 2;
    if (x - lastX < 40) return;
    labelled.add(i);
    lastX = x;
  });
  const act = active !== null ? data[active] : null;
  const readout = act ? (
    <>
      <b>{props.xTipFmt(act.x)}</b> · {Number.isFinite(act.value) ? act.value.toFixed(decimals) : '—'} {act.sub ? <span className="muted">· {act.sub}</span> : null}
    </>
  ) : (
    <span className="muted">{SCRUB_HINT}</span>
  );
  return (
    <Frame unit={props.unit} readout={readout} wrapRef={wrap} table={{ head: ['Week', props.unit], rows: data.map((d) => [props.xTipFmt(d.x), Number.isFinite(d.value) ? d.value.toFixed(decimals) : '']) }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={props.ariaLabel} {...scrub}>
        {active !== null && <rect x={L + active * bw} width={bw} y={T} height={H - T - B} className="scrub-col" />}
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} className="grid" />
            <text x={L - 6} y={sy(v) + 4} className="tick" textAnchor="end">
              {tick(v)}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const v = Number.isFinite(d.value) ? d.value : 0;
          const x = L + i * bw + 1, w = Math.max(1, bw - 2), y = sy(v), h = Math.max(0, sy(0) - y);
          const r = Math.min(4, w / 2, h);
          const dim = active !== null && active !== i;
          return (
            <g key={d.x}>
              {h > 0 && <path d={`M${x},${sy(0)}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${sy(0)}Z`} fill={color} opacity={dim ? 0.45 : d.x === props.highlight ? 1 : 0.85} />}
              {d.x === props.highlight && <rect x={x} width={w} y={sy(0) + 2} height={3} rx={1.5} fill="var(--text)" />}
              {labelled.has(i) && (
                <text x={Math.max(L + 12, x + w / 2)} y={H - 5} className="tick" textAnchor="middle">
                  {props.xTickFmt(d.x, i === Math.min(...labelled))}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </Frame>
  );
}

/** Forest plot: one row per marker, response size in units of its usual variation, with a 95% range. */
export function Forest(props: { rows: { id: string; label: string; v: number; lo: number; hi: number; filled: boolean; note?: string }[]; guide: number; onPick?: (id: string) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const W = useWidth(wrap);
  const labelW = Math.min(170, Math.round(W * 0.42)), R = 14, rowH = 30, T = 18;
  const H = T + props.rows.length * rowH + 22;
  const xmax = Math.max(1.6, ...props.rows.map((r) => (Number.isFinite(r.hi) ? r.hi : r.v)).filter(Number.isFinite));
  const xmin = Math.min(-0.5, ...props.rows.map((r) => (Number.isFinite(r.lo) ? r.lo : r.v)).filter(Number.isFinite));
  const sx = (x: number) => labelW + ((x - xmin) / (xmax - xmin)) * (W - labelW - R);
  const clip = (s: string) => (s.length * 6.6 > labelW - 6 ? s.slice(0, Math.floor((labelW - 12) / 6.6)) + '…' : s);
  return (
    <div className="chart" ref={wrap}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Response size of each marker the night after a hard session, in units of its usual variation">
        <line x1={sx(0)} x2={sx(0)} y1={T - 6} y2={H - 20} className="axis" />
        <line x1={sx(props.guide)} x2={sx(props.guide)} y1={T - 6} y2={H - 20} className="ref" />
        <text x={sx(props.guide) + 4} y={T - 6} className="ref-label">
          dependable ≥ {props.guide}
        </text>
        {niceTicks(xmin, xmax, 4).map((v) => (
          <text key={v} x={sx(v)} y={H - 6} className="tick" textAnchor="middle">
            {sgnTick(v)}×
          </text>
        ))}
        {props.rows.map((r, i) => {
          const y = T + i * rowH + rowH / 2;
          return (
            <g key={r.id} className={props.onPick ? 'pickable' : ''} onClick={() => props.onPick?.(r.id)}>
              <rect x={0} y={y - rowH / 2} width={W} height={rowH} fill="transparent" />
              <text x={0} y={y + 4} className="forest-label">
                {clip(r.label)}
              </text>
              {Number.isFinite(r.lo) && <line x1={sx(r.lo)} x2={sx(r.hi)} y1={y} y2={y} stroke="var(--text-2)" strokeWidth={2} strokeLinecap="round" />}
              {Number.isFinite(r.v) && <circle cx={sx(r.v)} cy={y} r={5} fill={r.filled ? 'var(--text)' : 'var(--surface)'} stroke="var(--text)" strokeWidth={1.75} />}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function Legend(props: { items: { name: string; color: string; dashed?: boolean }[] }) {
  return (
    <div className="legend">
      {props.items.map((i) => (
        <span key={i.name}>
          <i style={{ background: i.dashed ? 'transparent' : i.color, borderColor: i.color }} className={i.dashed ? 'dashed' : ''} />
          {i.name}
        </span>
      ))}
    </div>
  );
}
