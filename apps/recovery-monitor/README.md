# Recovery Monitor

A React app that reads an Apple Health export and works out:

- which of your recovery markers respond to training;
- which ones are too noisy to use;
- how many easy days you need after each kind of session;
- where you stand today.

It can also track a training plan against what you actually did.

Every rule is a deterministic function with its parameters in one config file. The same export always gives the same result, and the same code works for anyone's export. **METHOD.md** is the full specification.

## Use it

### In the browser

```bash
npm install
npm run dev        # http://localhost:5173
```

Then choose your `export.zip`. To get it on iPhone: Health → your picture → Export All Health Data.

The app has four sections: **Today** (the advice, your week and your markers), **Training** (plan and log), **Insights** (markers, recovery, trends) and **Data** (updating, settings, how it works). On a phone they are a tab bar; on a laptop, a sidebar. "Update data" (the chip at the top) opens a sheet where you can choose, paste or drop a new export.

Everything runs locally in the browser, in a Web Worker. A 1 GB export takes about 25 s on a laptop. The latest result and plan are kept in the browser (IndexedDB).

### From the command line

```bash
npx tsx cli/analyze.ts path/to/export.zip --plan plans/example-plan.json --out out
# writes out/analysis.json, out/report.md, out/analysis.sha256
```

`--config overrides.json` changes any parameter, for example `{"evaluation": {"baselineDays": 21}}`. The new config hash is recorded in the output.

### A page with your data built in (for a phone)

```bash
npm run build:single                                    # dist-single/index.html
node scripts/embed.mjs out/analysis.json publish/index.html
```

### Hosting on Cloudflare Pages

Workers & Pages → Create → Pages → Connect to Git → this repository, with:

- Root directory: `apps/recovery-monitor`
- Build command: `npm run build`
- Build output directory: `dist`
- Environment variable `NODE_VERSION` = `22`

Then in Supabase (Authentication → URL Configuration) set **Site URL** to the Pages address and add it under **Redirect URLs**, so sign-in links open the app.

## Other hosting

`npm run build` makes a static site in `dist/`. Any static host can serve it: GitHub Pages, Netlify, Cloudflare Pages or Vercel.

There is no server. The export never leaves the device.

## Accounts and sync (Supabase)

The hosted app asks people to sign in with an email link. After an export is analysed **in the browser**, only the results are saved to the user's own rows in Supabase: the latest analysis, daily marker values, sessions, an add-only log of each day's advice, and their plan. Every table has row-level security, so each person can read and write only their own rows. The export file itself is never uploaded. "Use without an account" keeps everything on that device only.

- Schema: `supabase/migrations/0001_recovery_monitor.sql`.
- The Supabase URL and publishable key default to the project in `src/app/cloud.ts`; override them with `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. The publishable key is meant to be public; access is enforced by the database.
- The single-file build that runs inside Claude (`npm run build:single`) has sync switched off.

## Plans

A plan is JSON: dated days, each with one of these kinds: `key`, `trial`, `long`, `easy`, `rest`, `cross` or `strength`.

Links to plan pages are optional. See `plans/example-plan.json` and Training › Plan. A plan is optional: without one the app works the same, and Training › Plan invites you to add one. Text after " — " in a day's `detail` is shown as the coaching cue. Signed-in users' plans are saved to their account.

## Layout

```
src/engine/            pure TypeScript, no DOM: the whole method
  parse/               streaming zip + XML + GPX readers
  clean.ts             duplicate workouts, home time zone, travel
  sessions.ts          sessions, personal references, classification
  nights.ts            nightly and daily marker values
  markers.ts           the catalogue of candidate markers
  evaluate.ts          baselines, noise, response curves, regression, tiers
  easyrun.ts           easy-run heart rate at matched speed
  status.ts            today's flags, recovery window, advice, volume gate
  plan.ts              plan vs actual, spacing checks
  analyze.ts           the pipeline
  config.ts            every parameter
src/App.tsx            app shell: sign-in, loading and saving, routes, the Update sheet
src/ui/                the dashboard, one file per section
  today.tsx            the advice, your week, your markers
  training.tsx         plan calendar and training log
  insights.tsx         markers (list, forest plot, detail), recovery, trends
  data.tsx             your data, appearance, export, how it works, glossary
  start.tsx            sign-in, first run, paste/drop/choose an export
  charts.tsx           hand-built SVG charts (tap to pin, show as table)
  format.ts            display-only formatting of engine text, dates and units
  route.ts             hash routes (#today, #training/plan, #insights/markers/<id>, …)
src/app/               web worker, storage
cli/analyze.ts         command-line runner
test/                  synthetic exports with planted effects + determinism tests
```

## Tests

```bash
npm test
```

The tests use two synthetic runners:

- One has a known response: sleeping HR +3 bpm on night 1 and +1.5 on night 2, and breathing rate +0.8/min after hard sessions. The engine must find both, call the pure-noise markers too noisy, and derive 2 easy days.
- The other has no response at all. The engine must call nothing dependable.

A second run must also give a byte-identical result.

## Versioning

Raise `ENGINE_VERSION` in `config.ts` whenever a rule changes, so that old and new results are never confused.
