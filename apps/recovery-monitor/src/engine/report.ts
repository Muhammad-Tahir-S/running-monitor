// Markdown report generated from an Analysis. Every number comes from the JSON, so the report
// can be audited line by line against analysis.json.
import type { Analysis, MarkerEval } from './types';

const n = (x: unknown, d = 1) => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(d) : '–');
const sgn = (x: unknown, d = 1) => (typeof x === 'number' && Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(d) : '–');

export function renderReport(a: Analysis): string {
  const L: string[] = [];
  const st = a.status as unknown as {
    asOf: string;
    recommendation: { level: string; text: string; reasons: string[] };
    flags: { label: string; level: string; detail: string }[];
    recovery: { lastDemanding: { date: string; cls: string } | null; earliestHard: string | null };
    volumeGate: { ok: boolean; detail: string[] };
    illness: { flag: boolean; detail: string };
  };
  const au = a.audit as Record<string, any>;
  L.push(`# Recovery report, data to ${a.generatedFor.asOf}`, '');
  L.push(`Engine ${a.engineVersion} · config ${a.configHash} · input fingerprint ${a.inputFingerprint}`, '');
  L.push('## Today', '', `**${st.recommendation.level.toUpperCase()}: ${st.recommendation.text}**`, '');
  for (const r of st.recommendation.reasons) L.push(`- ${r}`);
  if ((st.recommendation as { confidence?: string }).confidence) L.push('', `_${(st.recommendation as { confidence?: string }).confidence}_`);
  L.push('', '| Marker | Level | Detail |', '| --- | --- | --- |');
  for (const f of st.flags) L.push(`| ${f.label} | ${f.level} | ${f.detail} |`);
  L.push('', `Illness screen: ${st.illness.detail}.`);
  if (st.recovery.lastDemanding) L.push(`Last demanding session: ${st.recovery.lastDemanding.cls} on ${st.recovery.lastDemanding.date}; earliest next hard session ${st.recovery.earliestHard}.`);
  L.push(`Volume step: ${st.volumeGate.ok ? 'clear' : 'hold'}.`, ...st.volumeGate.detail.map((d) => `- ${d}`), '');
  L.push('## Conclusions', '');
  for (const c of a.conclusions) L.push(`- ${c.text} _(${c.evidence})_`);
  L.push('', '## Markers: what your data says', '', '| Marker | Tier | Coverage | Normal noise (SD) | Night/day 1 after hard (95% CI, n) | Night/day 2 | Back in range (hard) | Why |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
  const tierOrder = { dependable: 0, supporting: 1, 'too-noisy': 2, insufficient: 3 } as Record<string, number>;
  const evs = [...a.evaluation].sort((x, y) => tierOrder[x.tier] - tierOrder[y.tier] || y.bestStdEffect - x.bestStdEffect);
  const traj = (t: MarkerEval['hardK1'], d: number) => (t ? `${sgn(t.mean, d)} (${sgn(t.lo, d)} to ${sgn(t.hi, d)}, ${t.n})` : '–');
  for (const e of evs) {
    const d = (a.markers.find((m) => m.id === e.id)?.decimals ?? 1) as number;
    L.push(`| ${e.label} | ${e.tier} | ${Math.round(e.coverage * 100)}% | ${n(e.noiseSd, d)} ${e.unit} | ${traj(e.hardK1, d)} | ${traj(e.hardK2, d)} | ${e.timeToBaseline.hard ?? e.timeToBaseline.demanding ?? '–'} | ${e.reasons.join('; ')} |`);
  }
  L.push('', '## Recovery days', '', '| After a… | Easy days before the next hard session | Source | Detail |', '| --- | --- | --- | --- |');
  for (const g of a.recoveryGaps) L.push(`| ${g.key ? `${g.band}-load ${g.group} day` : g.cls} | ${g.easyDays} | ${g.source} | ${g.detail} |`);
  L.push('', '## Personal reference values', '');
  L.push(`- Maximum heart rate ${n(a.refs.hrMax, 0)} bpm (${a.refs.hrMaxNote}); resting ${n(a.refs.hrRest, 0)} bpm; fast running from ${n(a.refs.fastKmh, 2)} km/h.`);
  if (a.anchors) {
    const A = a.anchors.latest;
    L.push(`- Threshold heart rate (running) ${n(A.lthr.run.value, 0)} bpm (${A.lthr.run.confidence}: ${A.lthr.run.detail}); easy ceiling ${n(A.easyCeiling.run.value, 0)} bpm; critical speed ${n(A.cs.value, 2)} km/h (${A.cs.confidence}); walk/run split ${n(A.walkRunSplit.value, 2)} km/h.`);
  }
  L.push('', '## Sessions', '');
  const by = au.sessions.byClass as Record<string, number>;
  L.push(`${au.sessions.total} sessions, ${au.sessions.running} with running: ${Object.entries(by).map(([k, v]) => `${k} ${v}`).join(', ')}.`);
  L.push('', '## Data audit', '');
  L.push(`- Span ${au.span.first} to ${au.span.last} (${au.span.days} days); export dated ${au.exportDate}.`);
  L.push(`- Workouts ${au.workouts.total}, kept ${au.workouts.kept}, duplicates removed ${au.workouts.duplicatesRemoved}; running ${au.workouts.running} (${au.workouts.runningWithRoute} with GPS).`);
  L.push(`- Nights ${au.nights.total}, with usable sleeping heart rate ${au.nights.withSleepingHr}.`);
  L.push(`- Dense workout heart rate since ${au.denseHrSince ?? 'never'}.`);
  L.push(`- Excluded days (travel, illness ± padding): ${au.excludedDays}. Probable illness nights: ${(au.illnessNights as string[]).join('; ') || 'none'}.`);
  L.push('', '## Easy-run model', '');
  const er = a.easyRun as Record<string, any>;
  L.push(`${er.note}. ${er.windows} windows, ${er.runs} runs; speed band ${n(er.speedBand?.[0], 2)}–${n(er.speedBand?.[1], 2)} km/h; noise ${n(er.noiseSd)} bpm.`);
  for (const b of (er.bins || []) as { bin: string; mean: number; lo: number; hi: number; n: number }[]) L.push(`- ${b.bin} day(s) after a demanding session: ${sgn(b.mean)} bpm (${sgn(b.lo)} to ${sgn(b.hi)}, ${b.n} runs)`);
  if (a.plan) {
    const p = a.plan as Record<string, any>;
    L.push('', `## Plan: ${p.name}`, '', `Adherence: ${p.adherence.done} of ${p.adherence.planned} planned sessions done as planned.`, '');
    for (const u of p.upcoming as { date: string; title: string; warnings: string[] }[]) L.push(`- ${u.date} ${u.title}${u.warnings.length ? ` — ${u.warnings.join('; ')}` : ''}`);
  }
  L.push('', '## Method', '', 'See the Method page in the app, or METHOD.md in the repository, for every rule and threshold. The configuration used is embedded in analysis.json.');
  return L.join('\n') + '\n';
}
