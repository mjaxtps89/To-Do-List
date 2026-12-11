create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  category text not null check (category in ('Personal', 'Work', 'Study')),
  priority text not null check (priority in ('Low', 'Medium', 'High')),
  due_date date,
  due_time time,
  due_timezone text,
  reminder_device_id uuid,
  reminder_sent_at timestamptz,
  alarm_enabled boolean not null default false,
  completed boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.tasks
  add column if not exists due_time time,
  add column if not exists due_timezone text,
  add column if not exists reminder_device_id uuid,
  add column if not exists reminder_sent_at timestamptz,
  add column if not exists alarm_enabled boolean not null default false;

create table if not exists public.push_subscriptions (
  endpoint text primary key,
  device_id uuid not null,
  subscription jsonb not null,
  device_timezone text,
  updated_at timestamptz not null default now()
);

alter table public.push_subscriptions
  add column if not exists device_timezone text;

alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
grant all on public.push_subscriptions to service_role;

-- Profiles store app access status. New users start as pending and must be approved by an admin.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text unique,
  username text,
  display_name text not null default '',
  birthday date,
  role text not null default 'user' check (role in ('user', 'admin')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now()
);

alter table public.profiles
  add column if not exists username text,
  add column if not exists display_name text not null default '',
  add column if not exists birthday date;

with cleaned_usernames as (
  select
    id,
    coalesce(
      nullif(left(lower(regexp_replace(split_part(coalesce(email, ''), '@', 1), '[^a-zA-Z0-9_]', '', 'g')), 15), ''),
      'user'
    ) as candidate
  from public.profiles
  where username is null or btrim(username) = ''
),
base_usernames as (
  select
    id,
    case when char_length(candidate) >= 3 then candidate else 'user' end as base
  from cleaned_usernames
),
ranked_usernames as (
  select id, base, count(*) over (partition by base) as duplicate_count
  from base_usernames
)
update public.profiles as profile
set username = case
  when ranked.duplicate_count = 1 then ranked.base
  else left(ranked.base, 15) || '_' || substr(replace(profile.id::text, '-', ''), 1, 8)
end
from ranked_usernames as ranked
where profile.id = ranked.id;

update public.profiles
set display_name = left(coalesce(nullif(btrim(display_name), ''), username), 60)
where btrim(display_name) = '';

alter table public.profiles
  alter column username set not null;

alter table public.profiles
  drop constraint if exists profiles_username_format_check;
alter table public.profiles
  add constraint profiles_username_format_check
  check (username ~ '^[a-z0-9_]{3,24}$');

alter table public.profiles
  drop constraint if exists profiles_display_name_length_check;
alter table public.profiles
  add constraint profiles_display_name_length_check
  check (char_length(trim(display_name)) between 1 and 60);

create unique index if not exists profiles_username_lower_idx
  on public.profiles (lower(username));

create table if not exists public.user_profiles (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  display_name text not null check (char_length(trim(display_name)) between 1 and 60),
  photo_path text,
  bio text not null default '' check (char_length(bio) <= 500),
  contact text not null default '' check (char_length(contact) <= 160),
  interests text[] not null default '{}',
  tiktok_url text not null default '' check (char_length(tiktok_url) <= 200),
  updated_at timestamptz not null default now()
);

alter table public.user_profiles enable row level security;
revoke all on public.user_profiles from anon, authenticated;
grant select, insert, update on public.user_profiles to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'profile-photos',
  'profile-photos',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do nothing;

alter table public.profiles
  drop constraint if exists profiles_status_check;
alter table public.profiles
  add constraint profiles_status_check
  check (status in ('pending', 'approved', 'rejected', 'suspended'));

alter table public.profiles enable row level security;

-- Keep profile in sync when a user signs up.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  account_username text;
  account_display_name text;
  account_birthday date;
begin
  account_username := lower(trim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  if account_username !~ '^[a-z0-9_]{3,24}$' then
    raise exception 'Username must be 3 to 24 letters, numbers, or underscores.';
  end if;

  account_display_name := trim(coalesce(new.raw_user_meta_data ->> 'display_name', ''));
  if char_length(account_display_name) not between 1 and 60 then
    raise exception 'Display name must be between 1 and 60 characters.';
  end if;

  account_birthday := nullif(new.raw_user_meta_data ->> 'birthday', '')::date;
  if account_birthday is null or account_birthday > current_date then
    raise exception 'A valid birthday is required.';
  end if;

  insert into public.profiles (id, email, username, display_name, birthday, role, status)
  values (
    new.id,
    new.email,
    account_username,
    account_display_name,
    account_birthday,
    case when lower(new.email) = lower(coalesce(current_setting('app.admin_email', true), '')) then 'admin' else 'user' end,
    case when lower(new.email) = lower(coalesce(current_setting('app.admin_email', true), '')) then 'approved' else 'pending' end
  )
  on conflict (id) do update set email = excluded.email;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

create or replace function public.prevent_last_approved_admin_removal()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(487201, 1);

  if old.role = 'admin' and old.status = 'approved' then
    if tg_op = 'DELETE' then
      if (select count(*) from public.profiles where role = 'admin' and status = 'approved') <= 1 then
        raise exception 'The last approved admin cannot be deleted.';
      end if;
      return old;
    end if;

    if (new.role <> 'admin' or new.status <> 'approved')
      and (select count(*) from public.profiles where role = 'admin' and status = 'approved') <= 1 then
      raise exception 'The last approved admin cannot be demoted or disabled.';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists protect_last_approved_admin on public.profiles;
create trigger protect_last_approved_admin
before update or delete on public.profiles
for each row execute function public.prevent_last_approved_admin_removal();

-- Helper: true when the current user is an approved admin.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and status = 'approved'
  );
$$;

-- Helper: true when the current user is approved.
create or replace function public.is_approved()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'approved'
  );
$$;

drop function if exists public.is_mfa_verified();
drop function if exists public.create_email_otp_challenge(uuid, uuid, text);
drop function if exists public.complete_email_otp_challenge(uuid, uuid, boolean, text);
drop table if exists public.email_otp_challenges;
drop table if exists public.email_otp_requests;
drop table if exists public.mfa_verified_sessions;

drop policy if exists "Approved members can view member profiles" on public.user_profiles;
create policy "Approved members can view member profiles"
on public.user_profiles
for select
to authenticated
using (public.is_approved());

drop policy if exists "Approved users can create their member profile" on public.user_profiles;
create policy "Approved users can create their member profile"
on public.user_profiles
for insert
to authenticated
with check (user_id = auth.uid() and public.is_approved());

drop policy if exists "Approved users can update their member profile" on public.user_profiles;
create policy "Approved users can update their member profile"
on public.user_profiles
for update
to authenticated
using (user_id = auth.uid() and public.is_approved())
with check (user_id = auth.uid() and public.is_approved());

drop policy if exists "Approved members can view profile pictures" on storage.objects;
create policy "Approved members can view profile pictures"
on storage.objects
for select
to authenticated
using (bucket_id = 'profile-photos' and public.is_approved());

drop policy if exists "Users can upload their own profile pictures" on storage.objects;
create policy "Users can upload their own profile pictures"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'profile-photos'
  and (storage.foldername(name))[1] = auth.uid()::text
  and public.is_approved()
);

drop policy if exists "Users can update their own profile pictures" on storage.objects;
create policy "Users can update their own profile pictures"
on storage.objects
for update
to authenticated
using (
  bucket_id = 'profile-photos'
  and (storage.foldername(name))[1] = auth.uid()::text
  and public.is_approved()
)
with check (
  bucket_id = 'profile-photos'
  and (storage.foldername(name))[1] = auth.uid()::text
  and public.is_approved()
);

drop policy if exists "Users can delete their own profile pictures" on storage.objects;
create policy "Users can delete their own profile pictures"
on storage.objects
for delete
to authenticated
using (
  bucket_id = 'profile-photos'
  and (storage.foldername(name))[1] = auth.uid()::text
  and public.is_approved()
);

grant usage on schema public to anon, authenticated;
grant select, insert on public.profiles to authenticated;
revoke update on public.profiles from authenticated;
grant select, insert, update, delete on public.profiles to service_role;

drop policy if exists "Users can read own profile" on public.profiles;
create policy "Users can read own profile"
on public.profiles
for select
to authenticated
using (id = auth.uid() or public.is_admin());

drop policy if exists "Users can insert own profile" on public.profiles;
create policy "Users can insert own profile"
on public.profiles
for insert
to authenticated
with check (id = auth.uid() and role = 'user' and status = 'pending');

drop policy if exists "Admins can update profiles" on public.profiles;

-- Tasks: only approved signed-in users can access the shared task list.
alter table public.tasks enable row level security;

drop policy if exists "Users can manage their own tasks" on public.tasks;
drop policy if exists "Anyone can manage shared tasks" on public.tasks;
drop policy if exists "Approved users can manage tasks" on public.tasks;

create policy "Approved users can manage tasks"
on public.tasks
for all
to authenticated
using (public.is_approved())
with check (public.is_approved());

grant select, insert, update, delete on public.tasks to authenticated;
revoke all on public.tasks from anon;

-- Private workspace systems. Each approved account can access only its own records.
create table if not exists public.budget_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('income', 'expense')),
  amount numeric(12, 2) not null check (amount > 0),
  category text not null,
  description text not null default '',
  spent_on date not null default current_date,
  created_at timestamptz not null default now()
);

create table if not exists public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  description text not null default '',
  event_date date not null,
  start_time time,
  created_at timestamptz not null default now()
);

create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  body text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.flashcards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  question text not null,
  answer text not null,
  deck text not null default 'General',
  created_at timestamptz not null default now()
);

grant select, insert, update, delete on public.budget_entries, public.calendar_events, public.notes, public.flashcards to authenticated;

do $$
declare
  table_name text;
  policy_name text;
begin
  foreach table_name in array array['budget_entries', 'calendar_events', 'notes', 'flashcards']
  loop
    policy_name := 'Users can manage own ' || table_name;
    execute format('alter table public.%I enable row level security', table_name);
    execute format('drop policy if exists %I on public.%I', policy_name, table_name);
    execute format(
      'create policy %I on public.%I for all to authenticated using (user_id = auth.uid() and public.is_approved()) with check (user_id = auth.uid() and public.is_approved())',
      policy_name, table_name
    );
  end loop;
end $$;
