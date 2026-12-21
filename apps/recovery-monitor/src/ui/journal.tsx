// Journal: how you feel, sickness, time off and races. Kept per person (Supabase when signed in, this device
// otherwise). It informs; it never tells you what to do.
import { useEffect, useState } from 'react';
import type { JournalEntry } from '../app/cloud';
import { fmtDate } from './format';
import { Chip, Icon, Segmented } from './kit';
import { clock } from './performance';

export interface JournalStore {
  load: () => Promise<JournalEntry[]>;
  save: (e: JournalEntry) => Promise<void>;
  remove: (day: string) => Promise<void>;
}

const SCALES: { key: 'feeling' | 'soreness' | 'fatigue' | 'stress'; label: string; low: string; high: string }[] = [
  { key: 'feeling', label: 'How do you feel?', low: 'poor', high: 'great' },
  { key: 'soreness', label: 'Soreness', low: 'very sore', high: 'none' },
  { key: 'fatigue', label: 'Tiredness', low: 'exhausted', high: 'fresh' },
  { key: 'stress', label: 'Life stress', low: 'high', high: 'calm' },
];
const blank = (day: string): JournalEntry => ({ day, feeling: null, soreness: null, fatigue: null, stress: null, sick: false, time_off: false, note: null, race: null });
const parseTime = (t: string) => {
  const parts = t.trim().split(':').map(Number);
  if (!parts.length || parts.some((x) => !Number.isFinite(x))) return NaN;
  return parts.reduce((s, x) => s * 60 + x, 0);
};

export function Journal({ store, today }: { store: JournalStore; today: string }) {
  const [entries, setEntries] = useState<JournalEntry[] | null>(null);
  const [edit, setEdit] = useState<JournalEntry | null>(null);
  const [err, setErr] = useState('');
  const refresh = () =>
    store
      .load()
      .then((x) => setEntries([...x].sort((a, b) => b.day.localeCompare(a.day))))
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  useEffect(() => {
    refresh();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (edit) return <EntryForm entry={edit} onCancel={() => setEdit(null)} onSave={async (e) => {
    await store.save(e);
    setEdit(null);
    refresh();
  }} onDelete={entries?.some((x) => x.day === edit.day) ? async () => {
    await store.remove(edit.day);
    setEdit(null);
    refresh();
  } : undefined} />;

  const todays = entries?.find((e) => e.day === today);
  return (
    <div className="stack">
      <section className="card">
        <div className="card-head">
          <h3>Journal</h3>
          <p className="sub">Note how you feel, when you're sick or taking time off, and races. Entries sit beside your markers; nothing here changes the analysis.</p>
        </div>
        <button className="btn primary" onClick={() => setEdit(todays ?? blank(today))}>
          <Icon name="journal" size={18} /> {todays ? "Edit today's entry" : 'Add an entry for today'}
        </button>
        {err && <p className="crit-text foot">{err}</p>}
      </section>
      {entries && entries.length > 0 && (
        <section className="card flush">
          <ul className="jlist">
            {entries.map((e) => (
              <li key={e.day}>
                <div className="rowline between">
                  <b>{fmtDate(e.day, today)}</b>
                  <button className="textbtn small" onClick={() => setEdit(e)}>
                    Edit
                  </button>
                </div>
                <div className="rowline wrap">
                  {e.sick && <Chip tone="crit">Sick</Chip>}
                  {e.time_off && <Chip tone="neutral">Time off</Chip>}
                  {e.race && <Chip tone="good">Race: {e.race.km} km in {clock(e.race.sec)}</Chip>}
                  {SCALES.filter((s) => e[s.key] !== null).map((s) => (
                    <span key={s.key} className="minichip">
                      {s.label.replace('?', '')} {e[s.key]}/5
                    </span>
                  ))}
                </div>
                {e.note && <p className="foot">{e.note}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {entries && entries.length === 0 && <p className="foot center">No entries yet.</p>}
    </div>
  );
}

function EntryForm({ entry, onSave, onCancel, onDelete }: { entry: JournalEntry; onSave: (e: JournalEntry) => Promise<void>; onCancel: () => void; onDelete?: () => Promise<void> }) {
  const [e, setE] = useState<JournalEntry>(entry);
  const [raceKm, setRaceKm] = useState(entry.race ? String(entry.race.km) : '');
  const [raceTime, setRaceTime] = useState(entry.race ? clock(entry.race.sec) : '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const set = (k: keyof JournalEntry, v: unknown) => setE({ ...e, [k]: v });
  return (
    <section className="card">
      <form
        className="journal-form"
        onSubmit={async (ev) => {
          ev.preventDefault();
          const km = parseFloat(raceKm), sec = parseTime(raceTime);
          if ((raceKm || raceTime) && !(km > 0 && sec > 0)) {
            setMsg('Give the race distance in km and the time as mm:ss or h:mm:ss.');
            return;
          }
          setBusy(true);
          try {
            await onSave({ ...e, note: e.note?.trim() || null, race: km > 0 && sec > 0 ? { km, sec } : null });
          } catch (er) {
            setMsg(er instanceof Error ? er.message : String(er));
          } finally {
            setBusy(false);
          }
        }}
      >
        <div>
          <label className="lbl" htmlFor="j-day">
            Date
          </label>
          <input id="j-day" type="date" value={e.day} onChange={(x) => set('day', x.target.value)} required />
        </div>
        {SCALES.map((s) => (
          <div key={s.key}>
            <span className="lbl">
              {s.label} <span className="muted">(1 {s.low}, 5 {s.high})</span>
            </span>
            <Segmented
              label={s.label}
              value={e[s.key] === null ? '-' : String(e[s.key])}
              onChange={(v) => set(s.key, v === '-' ? null : Number(v))}
              items={[{ id: '-', label: '–' }, ...[1, 2, 3, 4, 5].map((n) => ({ id: String(n), label: String(n) }))]}
            />
          </div>
        ))}
        <label className="checkrow">
          <input type="checkbox" checked={e.sick} onChange={(x) => set('sick', x.target.checked)} /> Sick or unwell
        </label>
        <label className="checkrow">
          <input type="checkbox" checked={e.time_off} onChange={(x) => set('time_off', x.target.checked)} /> Taking time off training
        </label>
        <div>
          <label className="lbl" htmlFor="j-note">
            Note
          </label>
          <textarea id="j-note" rows={3} maxLength={2000} value={e.note ?? ''} onChange={(x) => set('note', x.target.value)} />
        </div>
        <div>
          <span className="lbl">Race (optional)</span>
          <div className="twocol">
            <input type="number" inputMode="decimal" step="0.001" min="0" placeholder="Distance, km" aria-label="Race distance in km" value={raceKm} onChange={(x) => setRaceKm(x.target.value)} />
            <input type="text" inputMode="numeric" placeholder="Time, e.g. 28:45" aria-label="Race time" value={raceTime} onChange={(x) => setRaceTime(x.target.value)} />
          </div>
        </div>
        {msg && <p className="crit-text foot">{msg}</p>}
        <div className="btnrow">
          <button className="btn primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save entry'}
          </button>
          <button type="button" className="btn secondary" onClick={onCancel}>
            Cancel
          </button>
          {onDelete && (
            <button type="button" className="btn secondary" onClick={() => onDelete()}>
              Delete entry
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
