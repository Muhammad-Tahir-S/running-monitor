// Hand-built SVG charts. Conventions: one y-axis with its unit named top-left, recessive grid, thin marks,
// at most three colours plus grey per chart, values shown in a readout line above the plot (tap to pin on touch,
// hover with a mouse) so nothing covers the data, an aria-label summary, and a "Show as table" alternative.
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

/** Nearest-index interaction: hover with a mouse, tap to pin (and tap again to release) on touch. */
function useActive<T>(items: T[], pos: (t: T) => number, W: number, toX: (v: number) => number) {
  const [active, setActive] = useState<number | null>(null);
  const pinned = useRef(false);
  const nearest = (clientX: number, el: Element) => {
    const r = el.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * W;
    let best = -1, bd = Infinity;
    items.forEach((it, i) => {
      const d = Math.abs(toX(pos(it)) - px);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best < 0 ? null : best;
  };
  const handlers = {
    onPointerMove: (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.pointerType !== 'mouse' || pinned.current) return;
      setActive(nearest(e.clientX, e.currentTarget));
    },
    onPointerLeave: (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.pointerType === 'mouse' && !pinned.current) setActive(null);
    },
    onPointerUp: (e: React.PointerEvent<SVGSVGElement>) => {
      const i = nearest(e.clientX, e.currentTarget);
      if (e.pointerType === 'mouse') {
        pinned.current = !(pinned.current && i === active);
        setActive(pinned.current ? i : i);
        return;
      }
      if (pinned.current && i === active) {
        pinned.current = false;
        setActive(null);
      } else {
        pinned.current = true;
        setActive(i);
      }
    },
  };
  return { active, handlers };
}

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
}) {
  const { series, decimals = 1 } = props;
  const wrap = useRef<HTMLDivElement>(null);
  const W = useWidth(wrap), H = props.height ?? (W >= 700 ? 220 : 180), L = 36, R = 12, T = 8, B = 22;
  const all = series.flatMap((s) => s.points.filter((p) => p.y !== null && Number.isFinite(p.y)));
  const xs = [...new Set(all.map((p) => p.x))].sort((a, b) => a - b);
  const x0 = xs[0] ?? 0, x1 = Math.max(xs[xs.length - 1] ?? 1, x0 + 1);
  const ys = [...all.map((p) => p.y as number), ...(props.refs ?? []).map((r) => r.y), ...(props.band ? [props.band.lo, props.band.hi] : []), ...(props.yCover ?? [])].filter(Number.isFinite);
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  const pad = (y1 - y0) * 0.08 || 1;
  y0 -= pad;
  y1 += pad;
  const sx = (x: number) => L + ((x - x0) / (x1 - x0)) * (W - L - R);
  const sy = (y: number) => T + (props.invert ? (y - y0) / (y1 - y0) : 1 - (y - y0) / (y1 - y0)) * (H - T - B);
  const { active, handlers } = useActive(xs, (x) => x, W, sx);
  const yf = props.yFmt ?? ((v: number) => v.toFixed(decimals));
  if (!all.length)
    return (
      <div className="chart-empty" ref={wrap}>
        No data in this range yet.
      </div>
    );
  const yt = niceTicks(y0, y1, 4);
  const xt = thinTicks((props.xTicks ?? niceTicks(x0, x1, W < 420 ? 3 : 5)).filter((x) => x >= x0 && x <= x1), sx, 44);
  const path = (s: Series) => {
    let d = '', pen = false, prev = -Infinity;
    for (const p of s.points) {
      if (p.y === null || !Number.isFinite(p.y)) {
        pen = false;
        continue;
      }
      if (p.x - prev > (s.maxGap ?? 3)) pen = false;
      d += `${pen ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`;
      pen = true;
      prev = p.x;
    }
    return d;
  };
  const ax = active !== null ? xs[active] : null;
  const readout =
    ax !== null ? (
      <>
        <b>{props.xTipFmt(ax)}</b>
        {series.map((s) => {
          const p = s.points.find((q) => q.x === ax);
          return p && p.y !== null && Number.isFinite(p.y) ? (
            <span key={s.name}>
              {' '}
              · {s.name} <b>{yf(p.y)}</b>
            </span>
          ) : null;
        })}
      </>
    ) : (
      props.defaultReadout ?? <span className="muted">Tap the chart for values</span>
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
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={props.ariaLabel} {...handlers}>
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
              {(st === 'line' || st === 'line-dots') && <path d={path(s)} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />}
              {st !== 'line' &&
                s.points.map((p) =>
                  p.y !== null && Number.isFinite(p.y) ? (
                    <circle key={p.x} cx={sx(p.x)} cy={sy(p.y)} r={st === 'faint-dots' ? 2 : 3} fill={color} opacity={st === 'faint-dots' ? 0.45 : 1} stroke={st === 'faint-dots' ? 'none' : 'var(--surface)'} strokeWidth={1.5} />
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
              const p = s.points.find((q) => q.x === ax);
              return p && p.y !== null && Number.isFinite(p.y) ? <circle key={i} cx={sx(ax)} cy={sy(p.y)} r={4.5} fill={s.color ?? 'var(--s1)'} stroke="var(--surface)" strokeWidth={2} /> : null;
            })}
          </g>
        )}
      </svg>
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
  const { active, handlers } = useActive(ks, (k) => k, W, sx);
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
      <span className="muted">Dots: average change. Bars: 95% range. Tap for values.</span>
    );
  const table = {
    head: ['Day', cls, ...(compare ? [compare] : [])],
    rows: ks.map((k) => [props.xLabel(k, false), fmtR(pick(main, k)), ...(compare ? [fmtR(pick(cmp, k))] : [])]),
  };
  return (
    <Frame unit={props.unit} readout={readout} table={table} wrapRef={wrap}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={props.ariaLabel} {...handlers}>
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
  const { active, handlers } = useActive(data.map((_, i) => i), (i) => i, W, sxI);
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
    <span className="muted">Tap a bar for the week</span>
  );
  return (
    <Frame unit={props.unit} readout={readout} wrapRef={wrap} table={{ head: ['Week', props.unit], rows: data.map((d) => [props.xTipFmt(d.x), Number.isFinite(d.value) ? d.value.toFixed(decimals) : '']) }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={props.ariaLabel} {...handlers}>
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

/** Where a marker sits relative to its alert lines (z in units of its usual 3-night variation). */
export function RangeStrip(props: { z: number; amber: number; red: number; level: string; label: string }) {
  const lo = -2, hi = Math.max(props.red + 1, Number.isFinite(props.z) ? props.z + 0.3 : 0);
  const pos = (v: number) => `${((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * 100}%`;
  const out = Number.isFinite(props.z) && (props.z > hi || props.z < lo);
  return (
    <div className="strip" role="img" aria-label={props.label}>
      <div className="strip-track">
        <span className="strip-zone warn" style={{ left: pos(props.amber), width: `calc(${pos(props.red)} - ${pos(props.amber)})` }} />
        <span className="strip-zone crit" style={{ left: pos(props.red), right: 0 }} />
        <span className="strip-zero" style={{ left: pos(0) }} />
        {Number.isFinite(props.z) && <span className={`strip-dot ${props.level}${out ? ' out' : ''}`} style={{ left: pos(props.z) }} />}
      </div>
    </div>
  );
}

/** Tiny line of recent values with the usual value as a dashed line (laptop rows). */
export function Spark(props: { values: (number | null)[]; base?: number }) {
  const W = 112, H = 28;
  const v = props.values.map((x) => (x === null || !Number.isFinite(x) ? null : x));
  const ys = [...(v.filter((x) => x !== null) as number[]), ...(props.base !== undefined && Number.isFinite(props.base) ? [props.base] : [])];
  if (ys.length < 2) return <svg width={W} height={H} aria-hidden />;
  const lo = Math.min(...ys), hi = Math.max(...ys);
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
      <path d={d} fill="none" stroke="var(--s1)" strokeWidth={1.75} />
    </svg>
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
