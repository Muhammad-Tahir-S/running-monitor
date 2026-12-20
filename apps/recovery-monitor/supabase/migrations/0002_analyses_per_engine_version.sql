-- One latest analysis per user per engine version, so a preview build with a new engine never overwrites
-- what the stable app shows (the stable app keeps using public.analyses).
create table public.analyses_v2 (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  engine_version text not null,
  export_id bigint references public.exports (id) on delete set null,
  as_of date not null,
  config_hash text not null,
  result jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, engine_version)
);
create index on public.analyses_v2 (export_id);
alter table public.analyses_v2 enable row level security;
create policy "own analyses" on public.analyses_v2 for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
