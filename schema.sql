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

-- Pro subscriptions. Only the Stripe webhook (server side, service role) writes here.
-- Traders can read their own row, so the app knows whether to unlock Pro.
create table if not exists public.subscriptions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  stripe_customer_id text unique,
  stripe_subscription_id text,
  status text not null default 'inactive',
  price_id text,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.subscriptions enable row level security;
drop policy if exists "Read own subscription" on public.subscriptions;
create policy "Read own subscription" on public.subscriptions
  for select to authenticated using (auth.uid() = user_id);

-- Strategy Lab: saved strategies, private to each trader.
create table if not exists public.strategies (
  user_id uuid not null references auth.users (id) on delete cascade,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.strategies enable row level security;
drop policy if exists "Own strategies: read" on public.strategies;
drop policy if exists "Own strategies: insert" on public.strategies;
drop policy if exists "Own strategies: update" on public.strategies;
drop policy if exists "Own strategies: delete" on public.strategies;
create policy "Own strategies: read" on public.strategies for select to authenticated using ((select auth.uid()) = user_id);
create policy "Own strategies: insert" on public.strategies for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Own strategies: update" on public.strategies for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Own strategies: delete" on public.strategies for delete to authenticated using ((select auth.uid()) = user_id);

-- Chart screenshots on trades: private bucket, each trader can only touch their own folder.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('charts', 'charts', false, 3145728, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;
drop policy if exists "Charts: read own" on storage.objects;
drop policy if exists "Charts: upload own" on storage.objects;
drop policy if exists "Charts: delete own" on storage.objects;
create policy "Charts: read own" on storage.objects for select to authenticated
  using (bucket_id = 'charts' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Charts: upload own" on storage.objects for insert to authenticated
  with check (bucket_id = 'charts' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Charts: delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'charts' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Strategy Lab price history (licensed). Private bucket with NO policies: only the "backtest"
-- edge function (service role) can read it, so traders get test results, never the candles.
-- Upload mnq.json here from Supabase -> Storage -> market-data.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('market-data', 'market-data', false, 20971520, array['application/json'])
on conflict (id) do nothing;

-- Daily count of strategy descriptions read by Claude (strategy-parse function), to cap API spend.
-- RLS on with no policies: only the function (service role) touches it.
create table if not exists public.lab_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  n integer not null default 0,
  primary key (user_id, day)
);
alter table public.lab_usage enable row level security;
