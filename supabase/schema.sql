create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  category text not null check (category in ('Personal', 'Work', 'Study')),
  priority text not null check (priority in ('Low', 'Medium', 'High')),
  due_date date,
  due_time time,
  alarm_enabled boolean not null default false,
  completed boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.tasks
  add column if not exists due_time time,
  add column if not exists alarm_enabled boolean not null default false;

-- Allow existing installations of the earlier signed-in schema to work without auth.
do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'tasks'
      and column_name = 'user_id'
  ) then
    alter table public.tasks alter column user_id drop not null;
  end if;
end;
$$;

alter table public.tasks enable row level security;

drop policy if exists "Users can manage their own tasks" on public.tasks;
drop policy if exists "Anyone can manage shared tasks" on public.tasks;

create policy "Anyone can manage shared tasks"
on public.tasks
for all
to anon, authenticated
using (true)
with check (true);

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.tasks to anon, authenticated;
