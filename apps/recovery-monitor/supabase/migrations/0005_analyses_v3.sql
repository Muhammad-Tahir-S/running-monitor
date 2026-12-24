-- Analyses from methodology-v2 builds (schema 4 on). The stable app (engine 0.4.0) reads public.analyses_v2 and falls
-- back to the newest row of any engine version there, which it cannot render (review I5). New builds therefore store
-- their analyses here, where the stable app never looks, and move their earlier preview rows (engines 0.5.0–0.10.1)
-- out of analyses_v2. schema_version lets a build skip analyses written by a later schema.
create table public.analyses_v3 (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  engine_version text not null,
  schema_version integer not null,
  export_id bigint references public.exports (id) on delete set null,
  as_of date not null,
  config_hash text not null,
  result jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, engine_version)
);
create index on public.analyses_v3 (export_id);
alter table public.analyses_v3 enable row level security;
create policy "own analyses" on public.analyses_v3 for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
