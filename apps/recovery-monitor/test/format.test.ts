import { describe, expect, it } from 'vitest';
import { deviation, fmtDate, levelWord, relDays, splitAdvice, tidy } from '../src/ui/format';
import { isAuthHash, parseHash, toHash } from '../src/ui/route';

const REF = '2026-12-20';

describe('tidy: engine sentences for display', () => {
  it('rewrites ISO dates and drops the year near the data date', () => {
    expect(tidy('hard session on 2026-12-19: your data says 2 easy day(s) before the next hard one', REF)).toBe('Hard session on Sat 19 Dec: your data says 2 easy days before the next hard one');
  });
  it('keeps the year for dates more than 300 days away', () => {
    expect(tidy('sessions before 2025-06-24 were left out', REF)).toBe('Sessions before Tue 24 Jun 2025 were left out');
  });
  it('strips the year from the engine long date form', () => {
    expect(tidy('Easy running only; the next hard session can be on Tue 22 Dec 2026.', REF)).toBe('Easy running only; the next hard session can be on Tue 22 Dec.');
  });
  it('pluralises day(s)', () => {
    expect(tidy('After a long session: 1 easy day(s) before the next hard one', REF)).toBe('After a long session: 1 easy day before the next hard one');
    expect(tidy('still up 6.3 bpm at 2 day(s)', REF)).toBe('Still up 6.3 bpm at 2 days');
    expect(tidy('(1 days after a demanding session)', REF)).toBe('(1 day after a demanding session)');
  });
  it('uses real minus signs and en dashes for ranges', () => {
    expect(tidy('last 3 nights average -0.308 ln ms', REF)).toBe('Last 3 nights average −0.308 ln ms');
    expect(tidy('HR about 95-110', REF)).toBe('HR about 95–110');
  });
  it('handles year-month and the max heart-rate note', () => {
    expect(tidy('stored as dense samples from 2025-08; before that', REF)).toBe('Stored as dense samples from Aug 2025; before that');
    expect(tidy('max heart rate used: 200 bpm (second-highest session peak of 546)')).toBe('Max heart rate used: 200 bpm (your second-highest peak across 546 sessions)');
  });
  it('tidies plan warnings and volume-gate lines', () => {
    expect(tidy('only 1 easy day(s) after the planned Short tune-up on 2027-01-08; your data suggests 2', REF)).toBe('Only 1 easy day after the planned Short tune-up on Fri 8 Jan; your data suggests 2');
    expect(tidy('Breathing rate during sleep, week of 2026-11-30: +0.62 /min (above ±0.38)', REF)).toBe('Breathing rate during sleep, week of Mon 30 Nov: +0.62 /min (above ±0.38)');
  });
  it('covers every recommendation text in the decision table', () => {
    const texts = [
      'Possible illness: no hard training until you have two normal nights.',
      'Make today easy and move the next hard session back a day.',
      'Easy running only; the next hard session can be on Tue 22 Dec 2026.',
      'Keep today easy; if a hard session is planned, shorten it or move it a day.',
      'One marker is up: train as planned but keep hard work controlled, and recheck tomorrow.',
      'Clear for planned training.',
    ];
    const heads = texts.map((t) => splitAdvice(t, REF).head);
    expect(heads).toEqual(['Possible illness', 'Make today easy and move the next hard session back a day', 'Easy running only', 'Keep today easy', 'One marker is up', 'Clear for planned training']);
    expect(splitAdvice(texts[2], REF).rest).toBe('The next hard session can be on Tue 22 Dec.');
  });
});

describe('dates and words', () => {
  it('formats dates', () => {
    expect(fmtDate('2026-12-19', REF)).toBe('Sat 19 Dec');
    expect(fmtDate('2026-12-19', REF, { weekday: false })).toBe('19 Dec');
    expect(relDays(2)).toBe('in 2 days');
    expect(relDays(1)).toBe('tomorrow');
  });
  it('turns levels into plain words without new thresholds', () => {
    expect(levelWord('green', 1, 0.5)).toBe('Normal');
    expect(levelWord('amber', 1, 0.5)).toBe('Higher than usual');
    expect(levelWord('amber', -1, -0.3)).toBe('Lower than usual');
    expect(levelWord('red', -1, -0.3)).toBe('Much lower than usual');
    expect(levelWord('na', 1, NaN)).toBe('No recent data');
  });
  it('shows HRV changes as percentages', () => {
    expect(deviation(-0.308, 'ln ms', 3)).toBe('−27%');
    expect(deviation(0.58, '/min', 2)).toBe('+0.58 /min');
  });
});

describe('routes', () => {
  it('redirects old hashes', () => {
    expect(toHash(parseHash('#markers'))).toBe('#recovery/markers');
    expect(toHash(parseHash('#sessions'))).toBe('#performance/log');
    expect(toHash(parseHash('#method'))).toBe('#data/method');
    expect(toHash(parseHash('#plan'))).toBe('#plan');
    expect(toHash(parseHash('#training/plan'))).toBe('#plan');
    expect(toHash(parseHash('#insights/markers/night_resp'))).toBe('#recovery/markers/night_resp');
    expect(toHash(parseHash('#insights/recovery'))).toBe('#recovery/days');
    expect(toHash(parseHash('#performance/run/1348'))).toBe('#performance/run/1348');
    expect(toHash(parseHash(''))).toBe('#today');
  });
  it('leaves sign-in redirects alone', () => {
    expect(isAuthHash('#access_token=abc&expires_in=3600&refresh_token=def&type=magiclink')).toBe(true);
    expect(isAuthHash('#error=access_denied&error_code=otp_expired')).toBe(true);
    expect(isAuthHash('#insights/markers')).toBe(false);
    expect(parseHash('#access_token=abc').section).toBe('today');
  });
  it('keeps marker detail ids', () => {
    expect(parseHash('#recovery/markers/night_resp')).toEqual({ section: 'recovery', sub: 'markers', id: 'night_resp' });
    expect(toHash(parseHash('#data'))).toBe('#data');
  });
});
