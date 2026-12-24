// Your profile: every personal value the rules are scaled by, with where it came from and how far to trust it.
import type { ReactNode } from 'react';
import type { Analysis, PersonalValue } from '../engine/types';
import type { Anchors } from '../engine/anchors';
import { familyName, fixed, fmtDate } from './format';
import { Chip, Icon, type Tone } from './kit';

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
        <span>
          {label}: <b>{show}</b>
        </span>
        <span className="foot">
          {v.detail}
          {v.window && v.window !== 'profile' ? ` (${v.window})` : ''}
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

const bpm = (v: PersonalValue) => (Number.isFinite(v.value) ? `${Math.round(v.value)} bpm` : '—');

export function ProfileCard({ a, today, correct }: { a: Analysis; today: string; correct?: ReactNode }) {
  if (!a.anchors) return <p className="foot">Update your data to see your personal anchors: threshold heart rate, zones, easy pace and the rest.</p>;
  const A: Anchors = a.anchors.latest;
  const easy = Object.entries(A.easySpeed).sort((x, y) => x[0].localeCompare(y[0]));
  return (
    <>
      <section className="card flush">
        <Row label="Age" v={A.age} show={Number.isFinite(A.age.value) ? `${A.age.value}` : '—'} extra={correct} />
        <Row label="Sex" v={A.sex} show={A.sex.value === 'unknown' ? 'not set' : A.sex.value} />
        <Row label="Max heart rate" v={A.hrMax} show={bpm(A.hrMax)} />
        <Row label="Resting heart rate" v={A.hrRest} show={bpm(A.hrRest)} />
        <Row label="Threshold heart rate (running)" v={A.lthr.run} show={bpm(A.lthr.run)} />
        <Row label="Threshold heart rate (cycling)" v={A.lthr.cycle} show={bpm(A.lthr.cycle)} />
        <Row label="Easy ceiling (running)" v={A.easyCeiling.run} show={bpm(A.easyCeiling.run)} />
        <Row label="Critical speed" v={A.cs} show={Number.isFinite(A.cs.value) ? `${paceOf(A.cs.value)} (${fixed(A.cs.value, 1)} km/h)` : '—'} />
        <Row label="Threshold power (cycling)" v={A.ftp} show={Number.isFinite(A.ftp.value) ? `${Math.round(A.ftp.value)} W` : '—'} />
        {easy.map(([k, v]) => {
          const [fam, part] = k.split(':');
          return <Row key={k} label={`Easy ${part ? `${part} ` : ''}pace, ${familyName(fam).toLowerCase()}`} v={v} show={`${paceOf(v.value)} (${fixed(v.value, 1)} km/h)`} />;
        })}
        <Row label="Walk/run split" v={A.walkRunSplit} show={`${fixed(A.walkRunSplit.value, 1)} km/h`} />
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
