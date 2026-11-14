-- Constellation Trade & Co. database
-- Paste this whole file into Supabase: SQL Editor → New query → Run.

-- Beta waitlist: anyone can join, nobody can read the list from the website.
create table if not exists public.waitlist (
  id bigint generated always as identity primary key,
  email text not null unique,
  source text,
  created_at timestamptz not null default now()
);
alter table public.waitlist enable row level security;
drop policy if exists "Anyone can join the waitlist" on public.waitlist;
create policy "Anyone can join the waitlist" on public.waitlist
  for insert to anon, authenticated with check (true);

-- Trades: each trader sees and changes only their own.
create table if not exists public.trades (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id text not null,
  data jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.trades enable row level security;
drop policy if exists "Own trades only" on public.trades;
create policy "Own trades only" on public.trades
  for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Session plan: one row per trader.
create table if not exists public.plans (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.plans enable row level security;
drop policy if exists "Own plan only" on public.plans;
create policy "Own plan only" on public.plans
  for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
