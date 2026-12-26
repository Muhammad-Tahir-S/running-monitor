// Your profile: every personal value the rules are scaled by, with where it came from and how far to trust it.
import { useState, type ReactNode } from 'react';
import { appRating, hasProfile, useInputs } from '../app/inputs';
import type { Analysis, PersonalValue } from '../engine/types';
import type { Anchors } from '../engine/anchors';
import { familyName, fixed, fmtDate } from './format';
import { Chip, Icon, InfoTip, Segmented, type Tone } from './kit';

const CONF: Record<string, { tone: Tone; label: string }> = {
  high: { tone: 'good', label: 'high' },
  medium: { tone: 'neutral', label: 'medium' },
  low: { tone: 'warn', label: 'estimated' },
  default: { tone: 'pending', label: 'default' },
};
const FLAG_TEXT: Record<string, string> = {
  'possible-artefact': 'Possible sensor spike ignored',
  'anchors-disagree-with-ratings': 'Your anchors disagree with your effort ratings',
  'no-age': 'No date of birth to check it against',
};

const paceOf = (kmh: number) => {
  if (!(kmh > 0)) return '—';
  const s = Math.round(3600 / kmh);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} /km`;
};

function Row({ label, v, show, extra }: { label: string; v: PersonalValue<unknown>; show: string; extra?: ReactNode }) {
  const c = CONF[v.confidence] ?? CONF.default;
  return (
    <div className="srow">
      <span className="srow-main">
        {/* the value never breaks inside, and the tip follows it in the same line flow (round 6) */}
        <span className="prow">
          {label}:{' '}
          <span className="nowrap">
            <b>{show}</b>
            {v.detail && (
              <InfoTip title={label}>
                {v.detail}
                {v.window && v.window !== 'profile' ? ` (${v.window})` : ''}
              </InfoTip>
            )}
          </span>
        </span>
        {(v.flags ?? []).map((f) => (
          <span key={f} className="foot warn-text">
            <Icon name="alert" size={13} /> {FLAG_TEXT[f] ?? f}
          </span>
        ))}
        {extra}
      </span>
      <Chip tone={c.tone}>{c.label}</Chip>
    </div>
  );
}

/** "Easy pace, run–walk 4:1 · run bouts" from 'run-walk 4:1:run' (round 6: the pattern's own colon is not the bout). */
export function easyLabel(k: string): string {
  const m = /^(.*):(run|walk)$/.exec(k);
  const fam = m ? m[1] : k;
  return `Easy pace, ${familyName(fam).toLowerCase()}${m ? ` · ${m[2]} bouts` : ''}`;
}

const bpm = (v: PersonalValue) => (Number.isFinite(v.value) ? `${Math.round(v.value)} bpm` : '—');

export function ProfileCard({ a, today, correct = <CorrectProfile /> }: { a: Analysis; today: string; correct?: ReactNode }) {
  if (!a.anchors) return <p className="foot">Update your data to see your personal anchors: threshold heart rate, zones, easy pace and the rest.</p>;
  const A: Anchors = a.anchors.latest;
  const easy = Object.entries(A.easySpeed).sort((x, y) => x[0].localeCompare(y[0]));
  return (
    <>
      <section className="card flush">
        <Row label="Age" v={A.age} show={Number.isFinite(A.age.value) ? `${A.age.value}` : '—'} />
        <Row label="Sex" v={A.sex} show={A.sex.value === 'unknown' ? 'not set' : A.sex.value} extra={correct} />
        <Row label="Max heart rate" v={A.hrMax} show={bpm(A.hrMax)} />
        <Row label="Resting heart rate" v={A.hrRest} show={bpm(A.hrRest)} />
        <Row label="Threshold heart rate (running)" v={A.lthr.run} show={bpm(A.lthr.run)} />
        <Row label="Threshold heart rate (cycling)" v={A.lthr.cycle} show={bpm(A.lthr.cycle)} />
        <Row label="Easy ceiling (running)" v={A.easyCeiling.run} show={bpm(A.easyCeiling.run)} />
        <Row label="Critical speed" v={A.cs} show={Number.isFinite(A.cs.value) ? `${paceOf(A.cs.value)} (${fixed(A.cs.value, 1)} km/h)` : '—'} />
        <Row label="Threshold power (cycling)" v={A.ftp} show={Number.isFinite(A.ftp.value) ? `${Math.round(A.ftp.value)} W` : '—'} />
        {easy.map(([k, v]) => {
          return <Row key={k} label={easyLabel(k)} v={v} show={`${paceOf(v.value)} (${fixed(v.value, 1)} km/h)`} />;
        })}
        <Row label="Walk/run speed" v={A.walkRunSplit} show={`${fixed(A.walkRunSplit.value, 1)} km/h`} />
      </section>
      {a.anchors.changes.length > 0 && (
        <section className="card">
          <div className="card-head">
            <h3>Changes</h3>
            <p className="sub">Anchors are re-estimated at each month end; changes of more than 5% or 5 bpm are listed.</p>
          </div>
          <ul className="foot list">
            {[...a.anchors.changes].reverse().slice(0, 12).map((ch) => (
              <li key={ch.anchor + ch.date}>
                {ch.anchor} {fixed(ch.from, ch.anchor === 'critical speed' ? 1 : 0)} → {fixed(ch.to, ch.anchor === 'critical speed' ? 1 : 0)}
                {ch.anchor === 'critical speed' ? ' km/h' : ' bpm'} on {fmtDate(ch.date, today)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** Correct date of birth and sex. Saved in the app; applies at the next data update (the export is not kept). */
export function CorrectProfile() {
  const api = useInputs();
  const [open, setOpen] = useState(false);
  const [dob, setDob] = useState(api?.inputs.profile?.dob ?? '');
  const [sex, setSex] = useState<string>(api?.inputs.profile?.sex ?? '');
  if (!api) return null;
  if (!open)
    return (
      <span className="foot">
        <button className="textbtn" onClick={() => setOpen(true)}>
          Correct age or sex
        </button>
        {hasProfile(api.inputs) && ' · corrected here, applies at the next update'}
      </span>
    );
  return (
    <span className="correct-form">
      <label className="foot">
        Date of birth <input type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
      </label>
      <Segmented
        label="Sex"
        value={sex || 'unset'}
        onChange={(v) => setSex(v === 'unset' ? '' : v)}
        items={[
          { id: 'unset', label: 'From the export' },
          { id: 'female', label: 'Female' },
          { id: 'male', label: 'Male' },
        ]}
      />
      <button
        className="btn small"
        onClick={async () => {
          const p: { dob?: string; sex?: 'male' | 'female' } = {};
          if (/^\d{4}-\d{2}-\d{2}$/.test(dob)) p.dob = dob;
          if (sex === 'male' || sex === 'female') p.sex = sex;
          await api.setProfile(p);
          setOpen(false);
        }}
      >
        Save
      </button>
      <span className="foot">Applies the next time you update your data.</span>
    </span>
  );
}

/** Rate an unrated session 1–10 in the app; it fills that workout's effort at the next update. */
export function RateSession({ start }: { start: number }) {
  const api = useInputs();
  const [open, setOpen] = useState(false);
  if (!api) return null;
  const saved = appRating(api.inputs, start);
  if (saved !== undefined && !open)
    return (
      <span className="foot">
        rated {saved} here, applies at next update{' '}
        <button className="textbtn" onClick={() => setOpen(true)}>
          change
        </button>
      </span>
    );
  if (!open)
    return (
      <button className="textbtn" onClick={() => setOpen(true)}>
        Rate
      </button>
    );
  return (
    <span className="rate-form">
      <Segmented
        label="Effort, 1 to 10"
        commit="explicit"
        value={String(saved ?? '')}
        onChange={async (v) => {
          await api.rate(new Date(start * 1000).toISOString(), Number(v));
          setOpen(false);
        }}
        items={Array.from({ length: 10 }, (_, i) => ({ id: String(i + 1), label: String(i + 1) }))}
      />
    </span>
  );
}
