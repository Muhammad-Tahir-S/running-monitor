// Sign-in, first run, and the "Update your data" panel (file picker, paste target, progress).
import { useState } from 'react';
import { sendMagicLink, verifyCode } from '../app/cloud';
import type { Progress } from '../app/runAnalysis';
import { Icon, Logo, useMedia } from './kit';

export function fileFromTransfer(dt: DataTransfer | null): File | null {
  if (!dt) return null;
  if (dt.files && dt.files.length) return dt.files[0];
  for (const it of Array.from(dt.items || [])) {
    if (it.kind === 'file') {
      const f = it.getAsFile();
      if (f) return f;
    }
  }
  return null;
}

const NO_FILE =
  "No file came through with that paste. Copy the export again (in Health: Export All Health Data, then Copy) and paste it here, or choose the file below.";

/** Turns clipboard items (from the Paste button) into a file, if any of them is one. */
async function fileFromClipboard(): Promise<{ file: File | null; types: string[] }> {
  const items = await navigator.clipboard.read();
  const types: string[] = [];
  for (const it of items) {
    types.push(...it.types);
    const t = it.types.find((x) => !x.startsWith('text/'));
    if (t) {
      const blob = await it.getType(t);
      return { file: new File([blob], t.includes('zip') ? 'export.zip' : 'pasted', { type: t }), types };
    }
    if (it.types.includes('text/plain')) {
      const text = (await (await it.getType('text/plain')).text()).trim();
      if (text.startsWith('{')) return { file: new File([text], 'pasted.json', { type: 'application/json' }), types };
    }
  }
  return { file: null, types };
}

/**
 * Where a copied export can be pasted. An editable area (like a chat composer), because iOS only offers Paste there
 * and Safari only hands pasted files to editable areas, not to plain text boxes:
 * tap it, then tap again (or hold) and choose Paste. The Paste button reads the clipboard directly where the browser
 * allows it. Either way, if no file arrives the message says so and points to the file picker.
 */
export function PasteTarget({ onFile, onError, tall }: { onFile: (f: File) => void; onError: (m: string) => void; tall?: boolean }) {
  const [hot, setHot] = useState(false);
  const canRead = typeof navigator !== 'undefined' && !!navigator.clipboard && typeof navigator.clipboard.read === 'function';
  return (
    <div className={`dropzone${tall ? ' tall' : ''}${hot ? ' hot' : ''}`}>
      <span className="dz-in">
        <Icon name="clip" size={22} />
        <b>Paste the copied export here</b>
      </span>
      <div
        className="dz-field"
        role="textbox"
        aria-label="Paste the export here"
        aria-multiline="false"
        contentEditable
        suppressContentEditableWarning
        data-placeholder="Tap here, then tap again and choose Paste"
        onBeforeInput={(e) => e.preventDefault()}
        onInput={(e) => {
          e.currentTarget.textContent = '';
        }}
        onPaste={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const f = fileFromTransfer(e.clipboardData);
          if (f) return onFile(f);
          const text = e.clipboardData.getData('text/plain').trim();
          if (text.startsWith('{')) return onFile(new File([text], 'pasted.json', { type: 'application/json' }));
          const types = Array.from(e.clipboardData.types || []).join(', ');
          onError(NO_FILE + (types ? ` (The clipboard offered: ${types}.)` : ''));
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setHot(true);
        }}
        onDragLeave={() => setHot(false)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setHot(false);
          const f = fileFromTransfer(e.dataTransfer);
          if (f) onFile(f);
        }}
      />
      {canRead && (
        <button
          type="button"
          className="btn secondary small"
          onClick={async () => {
            try {
              const { file, types } = await fileFromClipboard();
              if (file) onFile(file);
              else onError(NO_FILE + (types.length ? ` (The clipboard offered: ${types.join(', ')}.)` : ''));
            } catch {
              onError("The browser didn't allow reading the clipboard here. Tap the box above and use Paste, or choose the file.");
            }
          }}
        >
          Paste
        </button>
      )}
    </div>
  );
}

const PHASES: { id: Progress['phase']; label: string }[] = [
  { id: 'reading', label: 'Reading' },
  { id: 'analysing', label: 'Analysing' },
  { id: 'saving', label: 'Saving' },
];

/** Share of the whole bar each phase fills; saving only counts when signed in. */
const WEIGHT: Record<Progress['phase'], number> = { reading: 0.6, analysing: 0.3, saving: 0.1 };

function overall(p: Progress, phases: typeof PHASES) {
  let before = 0;
  for (const x of phases) {
    if (x.id === p.phase) break;
    before += WEIGHT[x.id];
  }
  const total = phases.reduce((t, x) => t + WEIGHT[x.id], 0);
  return Math.min(1, (before + WEIGHT[p.phase] * p.done) / total);
}

function caption(p: Progress) {
  if (p.detail) return `${p.detail}…`;
  if (p.phase === 'reading') return 'Reading the export. Large exports take about a minute';
  return 'Working…';
}

export function ProgressSteps({ p, cloud }: { p: Progress; cloud?: boolean }) {
  const phases = cloud ? PHASES : PHASES.filter((x) => x.id !== 'saving');
  const at = Math.max(0, phases.findIndex((x) => x.id === p.phase));
  const pct = Math.round(overall(p, phases) * 100);
  return (
    <div className="progress" role="status" aria-live="polite">
      <ol className="stepper">
        {phases.map((x, i) => (
          <li key={x.id} className={i < at ? 'done' : i === at ? 'on' : ''}>
            <span className="sdot">{i < at ? <Icon name="check" size={12} /> : i + 1}</span>
            {x.label}
          </li>
        ))}
      </ol>
      <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <div style={{ width: `${pct}%` }} />
      </div>
      <p className="foot">
        <b>{pct}%</b> · {caption(p)}
      </p>
    </div>
  );
}

/** The body of the Update sheet; also the first-run screen. */
export function UpdatePanel({ busy, err, onFile, onError, cloud, first }: { busy: Progress | null; err: string; onFile: (f: File) => void; onError: (m: string) => void; cloud: boolean; first?: boolean }) {
  const fine = useMedia('(pointer: fine)');
  if (busy) return <ProgressSteps p={busy} cloud={cloud} />;
  return (
    <div className="update">
      {first && (
        <ol className="howto">
          <li>
            <span className="num-badge">1</span>
            <span>
              In Health on your iPhone, tap your picture, then <b>Export All Health Data</b>.
            </span>
          </li>
          <li>
            <span className="num-badge">2</span>
            <span>
              Tap <b>Copy</b> (or Save to Files).
            </span>
          </li>
          <li>
            <span className="num-badge">3</span>
            <span>Come back and paste it below, or choose the file.</span>
          </li>
        </ol>
      )}
      <PasteTarget onFile={onFile} onError={onError} tall={first} />
      <label className="btn primary block">
        <Icon name="upload" size={18} /> Choose export.zip
        <input type="file" accept=".zip,.xml,.json" hidden onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
      </label>
      {fine && <p className="foot center">or drop the file anywhere on the page</p>}
      {err && (
        <p className="callout crit" role="alert">
          <Icon name="alert" size={18} /> <span>{err}</span>
        </p>
      )}
      <p className="foot privacy">
        <Icon name="lock" size={16} /> The export is read in this browser and never uploaded.{cloud ? ' Only the results are saved to your account.' : ''}
        {first ? ' The first analysis of a large export takes about a minute.' : ''}
      </p>
    </div>
  );
}

export function SignIn({ onLocal }: { onLocal: () => void }) {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | string>('idle');
  const [code, setCode] = useState('');
  const [checking, setChecking] = useState(false);
  return (
    <div className="signin-wrap">
      <div className="signin">
        <Logo size={40} />
        <h1>Recovery Monitor</h1>
        <p className="lede">Find out which of your Apple Health signals respond to your training, and what that means for today.</p>
        <ul className="points">
          <li>
            <Icon name="device" size={18} /> Your export is read on this device
          </li>
          <li>
            <Icon name="lock" size={18} /> Only results are saved, and only you can see them
          </li>
          <li>
            <Icon name="repeat" size={18} /> Same data in, same answer out
          </li>
        </ul>
        {state === 'sent' ? (
          <div className="sent">
            <p>
              Sent to <b>{email}</b>. Tap the link in the email, or type the 6-digit code from it here.
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setChecking(true);
                try {
                  await verifyCode(email.trim(), code);
                } catch (er) {
                  setState(`That code didn't work (${er instanceof Error ? er.message : String(er)}). Request a new one.`);
                } finally {
                  setChecking(false);
                }
              }}
            >
              <label htmlFor="code">Code from the email</label>
              <input id="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,10}" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="123456" />
              <button className="btn primary block" disabled={checking || code.length < 6}>
                {checking ? 'Checking…' : 'Sign in with code'}
              </button>
            </form>
            <button className="textbtn" onClick={() => setState('idle')}>
              Use a different email
            </button>
          </div>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setState('sending');
              try {
                await sendMagicLink(email.trim());
                setState('sent');
              } catch (er) {
                setState(er instanceof Error ? er.message : String(er));
              }
            }}
          >
            <label htmlFor="email">Email</label>
            <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
            <button className="btn primary block" disabled={state === 'sending'}>
              {state === 'sending' ? 'Sending…' : 'Email me a sign-in link'}
            </button>
          </form>
        )}
        {state !== 'idle' && state !== 'sending' && state !== 'sent' && <p className="crit-text foot">{state}</p>}
        <button className="btn secondary block twoline" onClick={onLocal}>
          Continue without an account
          <span>Results stay on this device</span>
        </button>
      </div>
    </div>
  );
}
