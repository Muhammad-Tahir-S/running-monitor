-- Recovery Monitor: per-user storage. Every table is keyed by user_id and protected by row-level
-- security, so each signed-in person can only read and write their own rows.
-- The heavy work (reading the Apple Health export) happens in the browser; only compact results land here.

-- One row per export a user has analysed (the export itself is never uploaded).
create table public.exports (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  input_fingerprint text not null,
  as_of date not null,
  engine_version text not null,
  config_hash text not null,
  file_name text,
  file_bytes bigint,
  analysed_at timestamptz not null default now(),
  unique (user_id, input_fingerprint, engine_version, config_hash)
);

-- The latest full analysis per user: what every device loads on open.
create table public.analyses (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  export_id bigint references public.exports (id) on delete set null,
  as_of date not null,
  engine_version text not null,
  config_hash text not null,
  result jsonb not null,
  updated_at timestamptz not null default now()
);

-- Nightly / daily marker values, upserted from each analysis (queryable history).
create table public.daily_facts (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  day date not null,
  facts jsonb not null,
  export_id bigint references public.exports (id) on delete set null,
  primary key (user_id, day)
);

-- Training sessions and how they were classified.
create table public.sessions (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  started_at timestamptz not null,
  day date not null,
  cls text not null,
  run_min real,
  run_km real,
  hr_avg real,
  trimp real,
  detail jsonb not null,
  export_id bigint references public.exports (id) on delete set null,
  primary key (user_id, started_at)
);

-- Add-only log of the advice the app gave for each day it was run on. Never updated.
create table public.advice_log (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  as_of date not null,
  engine_version text not null,
  config_hash text not null,
  level text not null,
  advice text not null,
  reasons jsonb not null,
  flags jsonb not null,
  export_id bigint references public.exports (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (user_id, as_of, engine_version, config_hash)
);

-- A user's training plan (optional).
create table public.plans (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  plan jsonb not null,
  updated_at timestamptz not null default now()
);

create index on public.exports (user_id, as_of desc);
create index on public.daily_facts (export_id);
create index on public.sessions (user_id, day);
create index on public.sessions (export_id);
create index on public.advice_log (export_id);
create index on public.analyses (export_id);

alter table public.exports enable row level security;
alter table public.analyses enable row level security;
alter table public.daily_facts enable row level security;
alter table public.sessions enable row level security;
alter table public.advice_log enable row level security;
alter table public.plans enable row level security;

-- own rows only
create policy "own exports" on public.exports for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own analysis" on public.analyses for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own daily facts" on public.daily_facts for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own sessions" on public.sessions for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own plan" on public.plans for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
-- the advice log can be read and added to, never changed
create policy "read own advice" on public.advice_log for select to authenticated
  using (user_id = (select auth.uid()));
create policy "add own advice" on public.advice_log for insert to authenticated
  with check (user_id = (select auth.uid()));
