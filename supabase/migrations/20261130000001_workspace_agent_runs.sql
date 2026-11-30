-- Agent-style Workspace extension.
-- This stores task/run state and an auditable activity timeline without enabling
-- arbitrary shell execution or granting tools access to another user's files.

create table if not exists public.engagera_workspace_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 180),
  prompt text not null check (char_length(prompt) between 1 and 12000),
  status text not null default 'queued' check (status in ('queued', 'running', 'completed', 'failed', 'cancelled')),
  selected_item_ids jsonb not null default '[]'::jsonb,
  result_item_id bigint references public.engagera_workspace_items(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists engagera_workspace_runs_user_idx
  on public.engagera_workspace_runs (user_id, updated_at desc);

create table if not exists public.engagera_workspace_run_events (
  id bigint generated always as identity primary key,
  run_id uuid not null references public.engagera_workspace_runs(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null check (event_type in ('plan', 'status', 'tool', 'artifact', 'error')),
  message text not null check (char_length(message) between 1 and 2000),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists engagera_workspace_run_events_idx
  on public.engagera_workspace_run_events (run_id, created_at asc);

alter table public.engagera_workspace_runs enable row level security;
alter table public.engagera_workspace_run_events enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'engagera_workspace_runs' and policyname = 'Users manage own workspace runs') then
    create policy "Users manage own workspace runs" on public.engagera_workspace_runs
      for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'engagera_workspace_run_events' and policyname = 'Users read own workspace run events') then
    create policy "Users read own workspace run events" on public.engagera_workspace_run_events
      for select using (auth.uid() = user_id);
  end if;
end $$;

grant all on public.engagera_workspace_runs to authenticated, service_role;
grant select on public.engagera_workspace_run_events to authenticated;
grant all on public.engagera_workspace_run_events to service_role;
