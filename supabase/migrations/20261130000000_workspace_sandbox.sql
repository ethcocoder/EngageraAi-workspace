-- Workspace Sandbox: user-isolated folders, files, archives, and audit records.
-- File bytes live in the private Supabase Storage bucket; PostgreSQL stores metadata only.

create table if not exists public.engagera_workspace_items (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  parent_id bigint references public.engagera_workspace_items(id) on delete cascade,
  kind text not null check (kind in ('folder', 'file', 'archive')),
  name text not null check (char_length(name) between 1 and 180),
  storage_path text,
  mime_type text,
  size_bytes bigint not null default 0 check (size_bytes >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint workspace_storage_required check (
    (kind = 'folder' and storage_path is null) or
    (kind in ('file', 'archive') and storage_path is not null)
  )
);

create unique index if not exists engagera_workspace_sibling_name_idx
  on public.engagera_workspace_items (user_id, coalesce(parent_id, 0), lower(name));
create index if not exists engagera_workspace_user_parent_idx
  on public.engagera_workspace_items (user_id, parent_id, kind, name);

create table if not exists public.engagera_workspace_audit_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null check (action in ('create_folder', 'upload', 'create_zip', 'download', 'delete')),
  item_id bigint,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists engagera_workspace_audit_user_idx
  on public.engagera_workspace_audit_log (user_id, created_at desc);

alter table public.engagera_workspace_items enable row level security;
alter table public.engagera_workspace_audit_log enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'engagera_workspace_items' and policyname = 'Users manage own workspace items') then
    create policy "Users manage own workspace items" on public.engagera_workspace_items
      for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'engagera_workspace_audit_log' and policyname = 'Users read own workspace audit') then
    create policy "Users read own workspace audit" on public.engagera_workspace_audit_log
      for select using (auth.uid() = user_id);
  end if;
end $$;

grant all on public.engagera_workspace_items to authenticated, service_role;
grant select on public.engagera_workspace_audit_log to authenticated;
grant all on public.engagera_workspace_audit_log to service_role;

insert into storage.buckets (id, name, public)
values ('workspace', 'workspace', false)
on conflict (id) do update set public = false;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'Workspace users read own files') then
    create policy "Workspace users read own files" on storage.objects for select to authenticated
      using (bucket_id = 'workspace' and (storage.foldername(name))[1] = (select auth.uid()::text));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'Workspace users upload own files') then
    create policy "Workspace users upload own files" on storage.objects for insert to authenticated
      with check (bucket_id = 'workspace' and (storage.foldername(name))[1] = (select auth.uid()::text));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'Workspace users delete own files') then
    create policy "Workspace users delete own files" on storage.objects for delete to authenticated
      using (bucket_id = 'workspace' and (storage.foldername(name))[1] = (select auth.uid()::text));
  end if;
end $$;
