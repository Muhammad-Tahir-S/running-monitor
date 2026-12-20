// A synthetic Apple Health export for a made-up runner whose response to training is known in advance.
// Used to check that the engine finds planted effects and ignores pure noise.
import { rng } from '../src/engine/stats';

export interface SynthOptions {
  days?: number;
  seed?: number;
  hrBump?: [number, number]; // sleeping HR rise on nights 1 and 2 after a hard session
  respBump?: number; // breathing-rate rise on night 1
  /** 'run' (default): heart rate high on hard days; 'lift': moderate heart rate, hard days marked by effort score 8 */
  sport?: 'run' | 'lift';
}

const pad = (n: number) => String(n).padStart(2, '0');
function stamp(ms: number): string {
  // local time is UTC+1, written the way Apple does
  const d = new Date(ms + 3600_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0100`;
}

export function synthExport(o: SynthOptions = {}): string {
  const days = o.days ?? 200, r = rng(o.seed ?? 7);
  const [b1, b2] = o.hrBump ?? [3, 1.5];
  const respBump = o.respBump ?? 0.8;
  const gauss = () => {
    let u = 0, v = 0;
    while (u === 0) u = r();
    while (v === 0) v = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const W = 'sourceName="Test’s Apple Watch" device="&lt;&lt;HKDevice: 0x0&gt;, name:Apple Watch, manufacturer:Apple Inc., model:Watch, hardware:Watch7,1, software:11.0&gt;"';
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', '<HealthData locale="en_GB">', `<ExportDate value="${stamp(Date.UTC(2026, 0, 1) + days * 864e5)}"/>`];
  const t0 = Date.UTC(2026, 0, 1) - 3600_000; // local midnight 1 Jan 2026
  const hard = new Set<number>();
  for (let d = 0; d < days; d++) {
    const dow = new Date(t0 + d * 864e5 + 3600_000).getUTCDay();
    const dayStart = t0 + d * 864e5;
    // runs: a hard session on Saturday (sometimes Friday or Sunday), easy runs Tuesday and Thursday,
    // with about one run in eight skipped, so the schedule is not perfectly regular
    const shift = Math.floor(d / 7) % 3 === 1 ? -1 : Math.floor(d / 7) % 5 === 2 ? 1 : 0;
    const hardDow = (6 + shift + 7) % 7;
    const skip = r() < 0.12;
    if (!skip && (dow === hardDow || dow === 2 || dow === 4)) {
      const isHard = dow === hardDow;
      if (isHard) hard.add(d);
      const lift = o.sport === 'lift';
      const start = dayStart + 7 * 3600_000, mins = isHard ? (lift ? 55 : 40) : lift ? 45 : 35;
      const hr: number[] = [];
      for (let s = 0; s < mins * 60; s += 5) {
        const main = isHard && s > 600 && s < 2100;
        const h = lift
          ? Math.round((isHard ? 128 : 112) + 12 * Math.sin(s / 40) + 3 * gauss())
          : Math.round((main ? 172 : 132) + 3 * gauss() + (isHard && s > 2000 && s < 2100 ? 14 : 0));
        hr.push(h);
        out.push(`<Record type="HKQuantityTypeIdentifierHeartRate" ${W} unit="count/min" startDate="${stamp(start + s * 1000)}" endDate="${stamp(start + s * 1000)}" value="${h}"/>`);
      }
      const avg = hr.reduce((a, b) => a + b, 0) / hr.length;
      out.push(
        `<Workout workoutActivityType="HKWorkoutActivityType${lift ? 'TraditionalStrengthTraining' : 'Running'}" duration="${mins}" durationUnit="min" ${W} startDate="${stamp(start)}" endDate="${stamp(start + mins * 60000)}">`,
        `<MetadataEntry key="HKIndoorWorkout" value="0"/>`,
        `<WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="${stamp(start)}" endDate="${stamp(start + mins * 60000)}" average="${avg.toFixed(1)}" minimum="${Math.min(...hr)}" maximum="${Math.max(...hr)}" unit="count/min"/>`,
        ...(lift ? [] : [`<WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" startDate="${stamp(start)}" endDate="${stamp(start + mins * 60000)}" sum="${(mins / 6.5).toFixed(2)}" unit="km"/>`]),
        `</Workout>`,
      );
      if (lift) out.push(`<Record type="HKQuantityTypeIdentifierWorkoutEffortScore" ${W} unit="appleEffortScore" startDate="${stamp(start)}" endDate="${stamp(start + mins * 60000)}" value="${isHard ? 8 : 4}"/>`);
    }
    // the night that ends on the morning of day d+1
    const sleepStart = dayStart + 23 * 3600_000, sleepEnd = sleepStart + 7.5 * 3600_000;
    const after = (k: number) => hard.has(d + 1 - k);
    const bumpHr = (after(1) ? b1 : 0) + (after(2) ? b2 : 0);
    const bumpResp = after(1) ? respBump : 0;
    const nightHr = 55 + 1.5 * gauss();
    const nightResp = 15 + 0.3 * gauss();
    out.push(
      `<Record type="HKCategoryTypeIdentifierSleepAnalysis" ${W} startDate="${stamp(sleepStart)}" endDate="${stamp(sleepEnd)}" value="HKCategoryValueSleepAnalysisAsleepCore">`,
      `<MetadataEntry key="HKTimeZone" value="Africa/Lagos"/>`,
      `</Record>`,
    );
    for (let t = sleepStart + 300_000; t < sleepEnd; t += 300_000) {
      out.push(`<Record type="HKQuantityTypeIdentifierHeartRate" ${W} unit="count/min" startDate="${stamp(t)}" endDate="${stamp(t)}" value="${Math.round(nightHr + bumpHr + 2 * gauss())}"/>`);
    }
    for (let t = sleepStart + 1800_000; t < sleepEnd; t += 1800_000) {
      out.push(`<Record type="HKQuantityTypeIdentifierRespiratoryRate" ${W} unit="count/min" startDate="${stamp(t)}" endDate="${stamp(t)}" value="${(nightResp + bumpResp + 0.2 * gauss()).toFixed(1)}"/>`);
    }
    out.push(`<Record type="HKQuantityTypeIdentifierAppleSleepingWristTemperature" ${W} unit="degC" startDate="${stamp(sleepStart)}" endDate="${stamp(sleepEnd)}" value="${(35 + 0.15 * gauss()).toFixed(2)}"/>`);
    out.push(`<Record type="HKQuantityTypeIdentifierRestingHeartRate" ${W} unit="count/min" startDate="${stamp(dayStart + 864e5)}" endDate="${stamp(dayStart + 864e5 + 3600_000)}" value="${Math.round(60 + 3 * gauss())}"/>`);
  }
  out.push('</HealthData>');
  return out.join('\n');
}
