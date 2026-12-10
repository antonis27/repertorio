-- Βάση για τον συγχρονισμό. Τρέξ' το μία φορά: Supabase -> SQL Editor -> New query -> Run.
-- Κάθε χρήστης βλέπει και αλλάζει μόνο τα δικά του (Row Level Security).

create table if not exists public.items (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('song', 'setlist')),
  id text not null,
  data jsonb,
  changed_at bigint not null,          -- πότε άλλαξε στη συσκευή (ms)
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create index if not exists items_user_updated on public.items (user_id, server_updated_at);

alter table public.items enable row level security;

drop policy if exists "items: own rows" on public.items;
create policy "items: own rows" on public.items
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.items to authenticated;

-- Ο server βάζει την ώρα του σε κάθε αλλαγή, και δεν αφήνει μια παλιότερη
-- έκδοση να γράψει πάνω σε νεότερη (π.χ. από συσκευή που ήταν καιρό offline).
create or replace function public.items_before_write() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.changed_at < old.changed_at then
    return null;
  end if;
  new.server_updated_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists items_before_write on public.items;
create trigger items_before_write
  before insert or update on public.items
  for each row execute function public.items_before_write();
