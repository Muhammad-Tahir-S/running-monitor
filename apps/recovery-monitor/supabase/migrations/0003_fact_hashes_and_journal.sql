-- Per-row hashes, so a new export only uploads the days and sessions that changed.
alter table public.daily_facts add column if not exists hash text;
alter table public.sessions add column if not exists hash text;

-- The journal: how you feel, sickness, time off and races, one row per person per day.
create table public.journal (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  day date not null,
  feeling smallint check (feeling between 1 and 5),
  soreness smallint check (soreness between 1 and 5),
  fatigue smallint check (fatigue between 1 and 5),
  stress smallint check (stress between 1 and 5),
  sick boolean not null default false,
  time_off boolean not null default false,
  note text check (char_length(note) <= 2000),
  race jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);
alter table public.journal enable row level security;
create policy "own journal" on public.journal for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
