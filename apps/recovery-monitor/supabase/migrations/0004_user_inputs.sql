-- In-app corrections and ratings (methodology v2, phase 6): one row per person. The raw export is never stored, so
-- these apply at the next analysis. Races come from the journal (0003).
create table public.user_inputs (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  profile jsonb not null default '{}'::jsonb, -- { dob?: 'YYYY-MM-DD', sex?: 'male' | 'female' }
  efforts jsonb not null default '[]'::jsonb, -- [{ start: ISO workout start, effort: 1–10 }]
  updated_at timestamptz not null default now()
);
alter table public.user_inputs enable row level security;
create policy "own inputs" on public.user_inputs for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
