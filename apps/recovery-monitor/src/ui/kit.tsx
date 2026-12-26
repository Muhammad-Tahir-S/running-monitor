// Small shared pieces: icons, tags, chips, segmented control, disclosure, sheet, toast, copy button.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as RSelect from '@radix-ui/react-select';
import { CLASS_NAME, TIER_NAME, LEVEL_NAME, clsVar } from './format';

type IconName =
  | 'today' | 'training' | 'insights' | 'data' | 'gauge' | 'journal' | 'chev' | 'back' | 'check' | 'alert' | 'x' | 'pause' | 'eye' | 'cal' | 'more' | 'upload' | 'thermo' | 'clip' | 'lock' | 'repeat' | 'device' | 'arrow-up' | 'info';

const PATHS: Record<IconName, ReactNode> = {
  today: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" />
    </>
  ),
  training: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="3" />
      <path d="M3.5 10h17M8 3v4M16 3v4M8 14h2M14 14h2" />
    </>
  ),
  insights: <path d="M3 13h4l2-5 3 9 2-6 1.5 2H21" />,
  data: (
    <>
      <ellipse cx="12" cy="6" rx="7.5" ry="3" />
      <path d="M4.5 6v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6M4.5 12v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6" />
    </>
  ),
  gauge: (
    <>
      <path d="M4.5 17a8.5 8.5 0 1 1 15 0" />
      <path d="m12 13 4-5" />
      <circle cx="12" cy="13" r="1.5" />
    </>
  ),
  journal: (
    <>
      <path d="M6 3.5h10.5a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H6z" />
      <path d="M6 3.5v17M9.5 8h6M9.5 11.5h6" />
    </>
  ),
  chev: <path d="m9 6 6 6-6 6" />,
  back: <path d="m15 6-6 6 6 6" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  alert: (
    <>
      <path d="M12 8v5" />
      <path d="M12 16.5v.5" />
      <path d="M10.3 3.9 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
    </>
  ),
  x: <path d="M6 6l12 12M18 6 6 18" />,
  pause: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M10 9v6M14 9v6" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.75" />
    </>
  ),
  cal: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="3" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
  more: (
    <>
      <circle cx="6" cy="12" r="1.2" />
      <circle cx="12" cy="12" r="1.2" />
      <circle cx="18" cy="12" r="1.2" />
    </>
  ),
  upload: <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" />,
  thermo: (
    <>
      <path d="M10 13.5V5a2 2 0 1 1 4 0v8.5a4 4 0 1 1-4 0Z" />
      <path d="M12 9v7" />
    </>
  ),
  clip: (
    <>
      <rect x="6" y="4.5" width="12" height="16" rx="2.5" />
      <path d="M9.5 4.5V3.5h5v1M9.5 10h5M9.5 14h5" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
    </>
  ),
  repeat: <path d="M17 3l3 3-3 3M20 6H8a4 4 0 0 0-4 4M7 21l-3-3 3-3M4 18h12a4 4 0 0 0 4-4" />,
  device: (
    <>
      <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
      <path d="M11 18.5h2" />
    </>
  ),
  'arrow-up': <path d="M12 19V5M6 11l6-6 6 6" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8v.5" />
    </>
  ),
};

export function Icon({ name, size = 20, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={`icon ${className ?? ''}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {PATHS[name]}
    </svg>
  );
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg className="logo" viewBox="0 0 24 24" width={size} height={size} aria-hidden>
      <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M3 13h4l2-5 3 9 2-6 1.5 2H21" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function TierTag({ tier }: { tier: string }) {
  return (
    <span className={`tag tier-${tier}`}>
      <i aria-hidden className="glyph" />
      {TIER_NAME[tier] ?? tier}
    </span>
  );
}

export function ClassTag({ cls, label }: { cls: string; label?: string }) {
  return (
    <span className="tag">
      <i className="dot" style={{ background: clsVar(cls) }} aria-hidden />
      {label ?? CLASS_NAME[cls] ?? cls}
    </span>
  );
}

/** The session label as one compact tag: sport, structure, an intensity dot and the duration word. */
export function LabelTag({ label }: { label: { sport: string; family: string; pattern: string | null; intensity: string; duration: string; text: string } }) {
  const [sport, fam, inten, dur] = label.text.split(' / ');
  const color = label.intensity === 'hard' ? 'var(--cls-hard)' : label.intensity === 'moderate' ? 'var(--cls-moderate)' : label.intensity === 'easy' ? 'var(--cls-easy)' : 'var(--cls-other)';
  return (
    <span className="tag" title={label.text}>
      <i className="dot" style={{ background: color }} aria-hidden />
      <span className="lt-sport">{sport}</span> <span className="lt-sep">·</span> {fam} <span className="lt-sep">·</span> {inten}
      {dur && dur !== '—' && dur !== 'Normal' ? (
        <>
          {' '}
          <span className="lt-sep">·</span> {dur}
        </>
      ) : null}
    </span>
  );
}

const LEVEL_ICON: Record<string, 'check' | 'alert' | 'x' | 'pause'> = { green: 'check', amber: 'alert', red: 'x', na: 'pause' };
export function StatusPill({ level, label }: { level: string; label?: string }) {
  return (
    <span className={`pill ${level}`}>
      <span className="pill-icon">
        <Icon name={LEVEL_ICON[level] ?? 'pause'} size={14} />
      </span>
      {label ?? LEVEL_NAME[level]}
    </span>
  );
}

export type Tone = 'good' | 'warn' | 'crit' | 'neutral' | 'pending';
export function Chip({ tone, icon, children }: { tone: Tone; icon?: IconName; children: ReactNode }) {
  return (
    <span className={`chip ${tone}`}>
      {icon && <Icon name={icon} size={13} />}
      {children}
    </span>
  );
}

/**
 * Segmented control (round 6, I2, I3).
 *  - kind 'radio' (default): a value choice such as a filter, radio-group semantics; arrows move and select, as the
 *    radio pattern expects. With `commit="explicit"` arrows only move focus and Enter, Space or a tap selects (for a
 *    choice that saves at once, such as an effort rating).
 *  - kind 'tabs': section views, a tablist (aria-selected, aria-controls); arrows move focus, Enter or Space opens.
 * Arrow keys in both directions (left/up, right/down), Home and End. One tab stop: the selected item, or the first
 * when nothing is selected.
 */
export function Segmented<T extends string>({ items, value, onChange, label, kind = 'radio', commit, controls }: { items: { id: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; label: string; kind?: 'radio' | 'tabs'; commit?: 'move' | 'explicit'; controls?: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const sel = items.findIndex((it) => it.id === value);
  const [focus, setFocus] = useState<number | null>(null);
  const stop = focus ?? (sel >= 0 ? sel : 0);
  const explicit = (commit ?? (kind === 'tabs' ? 'explicit' : 'move')) === 'explicit';
  const tabs = kind === 'tabs';
  return (
    <div className="seg" role={tabs ? 'tablist' : 'radiogroup'} aria-label={label} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setFocus(null)}>
      {items.map((it, i) => (
        <button
          key={it.id}
          ref={(el) => (refs.current[i] = el)}
          type="button"
          role={tabs ? 'tab' : 'radio'}
          {...(tabs ? { 'aria-selected': it.id === value, 'aria-controls': controls } : { 'aria-checked': it.id === value })}
          tabIndex={i === stop ? 0 : -1}
          className={it.id === value ? 'on' : ''}
          onClick={() => onChange(it.id)}
          onFocus={() => setFocus(i)}
          onKeyDown={(e) => {
            const n = items.length;
            const j = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (i + 1) % n : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
            if (j < 0) return;
            e.preventDefault();
            if (!explicit) onChange(items[j].id);
            setFocus(j);
            refs.current[j]?.focus();
          }}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A select built the way shadcn/ui builds its Select (Radix Select primitives: trigger, portal content, viewport, item
 * with an indicator), styled with the app's own tokens instead of Tailwind (round 4). Touch, keyboard (type-ahead,
 * arrows, Home/End, Escape) and screen readers come from Radix; the list sits in a portal so it is never clipped.
 */
export function Select<T extends string>({ value, onChange, items, label, className }: { value: T; onChange: (v: T) => void; items: { id: T; label: ReactNode; text?: string }[]; label: string; className?: string }) {
  return (
    <RSelect.Root value={value} onValueChange={(v) => onChange(v as T)}>
      <RSelect.Trigger className={`sel-trigger${className ? ' ' + className : ''}`} aria-label={label}>
        <span className="sel-value">
          <RSelect.Value />
        </span>
        <RSelect.Icon className="sel-icon">
          <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </RSelect.Icon>
      </RSelect.Trigger>
      <RSelect.Portal>
        <RSelect.Content className="sel-content" position="popper" sideOffset={4} collisionPadding={12}>
          <RSelect.ScrollUpButton className="sel-scroll">▲</RSelect.ScrollUpButton>
          <RSelect.Viewport className="sel-viewport">
            {items.map((it) => (
              <RSelect.Item key={it.id} value={it.id} className="sel-item" textValue={it.text}>
                <RSelect.ItemText>{it.label}</RSelect.ItemText>
                <RSelect.ItemIndicator className="sel-check">
                  <svg viewBox="0 0 24 24" width={14} height={14} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
                    <path d="m5 12 5 5 9-10" />
                  </svg>
                </RSelect.ItemIndicator>
              </RSelect.Item>
            ))}
          </RSelect.Viewport>
          <RSelect.ScrollDownButton className="sel-scroll">▼</RSelect.ScrollDownButton>
        </RSelect.Content>
      </RSelect.Portal>
    </RSelect.Root>
  );
}

/** Single-select filter chips (a radio group visually styled as chips). */
export function FilterChips<T extends string>({ items, value, onChange, label }: { items: { id: T; label: ReactNode; count?: number; color?: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="fchips" role="radiogroup" aria-label={label}>
      {items.map((it) => (
        <button key={it.id} role="radio" aria-checked={it.id === value} className={it.id === value ? 'on' : ''} onClick={() => onChange(it.id)}>
          {it.color && <i className="dot" style={{ background: it.color }} aria-hidden />}
          {it.label}
          {it.count !== undefined && <span className="count">{it.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Disclosure({ summary, children, open, className }: { summary: ReactNode; children: ReactNode; open?: boolean; className?: string }) {
  return (
    <details className={`disc ${className ?? ''}`} open={open}>
      <summary>
        <span>{summary}</span>
        <Icon name="chev" size={16} className="disc-chev" />
      </summary>
      <div className="disc-body">{children}</div>
    </details>
  );
}

/** Bottom sheet on phones, centred dialog on laptops. Uses the native <dialog>, so focus and Escape work. */
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      try {
        d.showModal();
      } catch {
        d.setAttribute('open', '');
      }
    }
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-label={title}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="sheet-inner">
        <div className="grabber" aria-hidden />
        <div className="sheet-head">
          <h2>{title}</h2>
          <button className="iconbtn" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function Toast({ text }: { text: string }) {
  return (
    <div className="toast-wrap" role="status" aria-live="polite">
      {text && <div className="toast">{text}</div>}
    </div>
  );
}

export function CopyBtn({ label, text, className = 'btn secondary' }: { label: string; text: () => string; className?: string }) {
  const [done, setDone] = useState('');
  return (
    <button
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text());
          setDone('Copied');
        } catch {
          setDone('Copy was blocked');
        }
        setTimeout(() => setDone(''), 2000);
      }}
    >
      {done || label}
    </button>
  );
}

/** A small overflow menu (⋯) built on <details>, so it needs no positioning library. */
export function Overflow({ label, items }: { label: string; items: { label: string; onClick: () => void; danger?: boolean }[] }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false;
    };
    addEventListener('click', close);
    return () => removeEventListener('click', close);
  }, []);
  return (
    <details className="overflow" ref={ref}>
      <summary className="iconbtn" aria-label={label}>
        <Icon name="more" />
      </summary>
      <div className="menu" role="menu">
        {items.map((it) => (
          <button
            key={it.label}
            role="menuitem"
            className={it.danger ? 'danger' : ''}
            onClick={() => {
              if (ref.current) ref.current.open = false;
              it.onClick();
            }}
          >
            {it.label}
          </button>
        ))}
      </div>
    </details>
  );
}

export const framed = (() => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();

export function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** True while the media query matches (e.g. the laptop layout). */
export function useMedia(q: string): boolean {
  const get = () => (typeof matchMedia === 'function' ? matchMedia(q).matches : false);
  const [m, setM] = useState(get);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener?.('change', on);
    on();
    return () => mq.removeEventListener?.('change', on);
  }, [q]);
  return m;
}

/** Target-by-target checks for a plan day. */
export function Checks({ checks }: { checks: { label: string; target: string; actual: string; met: boolean | null }[] }) {
  if (!checks.length) return null;
  return (
    <ul className="checks">
      {checks.map((c) => (
        <li key={c.label} className={c.met === false ? 'bad' : c.met ? 'ok' : 'na'}>
          <Icon name={c.met === false ? 'x' : c.met ? 'check' : 'pause'} size={14} />
          <span>
            {c.label}: <b>{c.actual}</b> <span className="muted">· target {c.target}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A small (i) button that opens a short explanation of the published rule behind a number, with its source.
 * The panel opens below the button and is shifted sideways so it always stays on screen. */
export function InfoTip({ title, children, href, source }: { title: string; children: ReactNode; href?: string; source?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const place = () => {
    const d = ref.current;
    if (!d?.open) return;
    const body = d.querySelector<HTMLElement>('.infotip-body');
    if (!body) return;
    const vw = document.documentElement.clientWidth;
    const margin = 8;
    const width = Math.min(300, vw - 2 * margin);
    const left = d.getBoundingClientRect().left;
    // default: the panel's left edge 8px left of the button; clamp it inside the viewport
    const x = Math.min(Math.max(-8, margin - left), vw - margin - width - left);
    body.style.width = `${width}px`;
    body.style.left = `${x}px`;
  };
  useEffect(() => {
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  });
  return (
    <details className="infotip" ref={ref} onToggle={place}>
      <summary aria-label={`About ${title}`}>
        <Icon name="info" size={16} />
      </summary>
      <div className="infotip-body" role="note">
        <b>{title}</b>
        <div>{children}</div>
        {href && (
          <a href={href} target="_blank" rel="noreferrer">
            {source ?? 'Source'} ↗
          </a>
        )}
      </div>
    </details>
  );
}
