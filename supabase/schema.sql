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
  role text not null default 'user' check (role in ('user', 'admin')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now()
);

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
begin
  insert into public.profiles (id, email, role, status)
  values (
    new.id,
    new.email,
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

-- A verified record is bound to the Supabase auth session, not just the user.
create table if not exists public.email_otp_challenges (
  session_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  code_hash text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts between 0 and 5)
);

create table if not exists public.email_otp_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  requested_at timestamptz not null default now()
);

create index if not exists email_otp_requests_user_time_idx
  on public.email_otp_requests (user_id, requested_at desc);

create table if not exists public.mfa_verified_sessions (
  session_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  verified_at timestamptz not null default now(),
  expires_at timestamptz not null
);

alter table public.email_otp_challenges enable row level security;
alter table public.email_otp_requests enable row level security;
alter table public.mfa_verified_sessions enable row level security;
revoke all on public.email_otp_challenges, public.email_otp_requests, public.mfa_verified_sessions
  from public, anon, authenticated;
grant all on public.email_otp_challenges, public.email_otp_requests, public.mfa_verified_sessions
  to service_role;

create or replace function public.create_email_otp_challenge(
  p_user_id uuid,
  p_session_id uuid,
  p_code_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  latest_request timestamptz;
  oldest_request timestamptz;
  request_count integer;
  retry_seconds integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  if exists (
    select 1 from public.mfa_verified_sessions
    where session_id = p_session_id and user_id = p_user_id and expires_at > now()
  ) then
    return jsonb_build_object('allowed', false, 'verified', true, 'retry_after', 0);
  end if;

  delete from public.email_otp_requests where requested_at < now() - interval '1 hour';
  delete from public.email_otp_challenges where expires_at < now() - interval '1 day';
  delete from public.mfa_verified_sessions where expires_at < now() - interval '1 day';

  select count(*)::integer, min(requested_at), max(requested_at)
  into request_count, oldest_request, latest_request
  from public.email_otp_requests
  where user_id = p_user_id and requested_at >= now() - interval '15 minutes';

  if latest_request > now() - interval '60 seconds' then
    retry_seconds := greatest(1, ceil(extract(epoch from (latest_request + interval '60 seconds' - now())))::integer);
    return jsonb_build_object('allowed', false, 'retry_after', retry_seconds);
  end if;

  if request_count >= 5 then
    retry_seconds := greatest(1, ceil(extract(epoch from (oldest_request + interval '15 minutes' - now())))::integer);
    return jsonb_build_object('allowed', false, 'retry_after', retry_seconds);
  end if;

  insert into public.email_otp_requests (user_id) values (p_user_id);
  insert into public.email_otp_challenges (session_id, user_id, code_hash, expires_at, attempts)
  values (p_session_id, p_user_id, p_code_hash, now() + interval '10 minutes', 0)
  on conflict (session_id) do update
  set user_id = excluded.user_id,
      code_hash = excluded.code_hash,
      created_at = now(),
      expires_at = excluded.expires_at,
      attempts = 0;

  return jsonb_build_object('allowed', true, 'retry_after', 0);
end;
$$;

create or replace function public.complete_email_otp_challenge(
  p_user_id uuid,
  p_session_id uuid,
  p_code_valid boolean,
  p_code_hash text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  challenge public.email_otp_challenges%rowtype;
begin
  select * into challenge
  from public.email_otp_challenges
  where session_id = p_session_id and user_id = p_user_id
  for update;

  if not found then return 'invalid'; end if;
  if challenge.expires_at <= now() then
    delete from public.email_otp_challenges where session_id = p_session_id;
    return 'expired';
  end if;
  if challenge.attempts >= 5 then
    delete from public.email_otp_challenges where session_id = p_session_id;
    return 'locked';
  end if;
  if not p_code_valid or challenge.code_hash <> p_code_hash then
    update public.email_otp_challenges
    set attempts = attempts + 1
    where session_id = p_session_id;
    return 'invalid';
  end if;

  insert into public.mfa_verified_sessions (session_id, user_id, expires_at)
  values (p_session_id, p_user_id, now() + interval '12 hours')
  on conflict (session_id) do update
  set user_id = excluded.user_id,
      verified_at = now(),
      expires_at = excluded.expires_at;

  delete from public.email_otp_challenges where session_id = p_session_id;
  return 'verified';
end;
$$;

revoke all on function public.create_email_otp_challenge(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.complete_email_otp_challenge(uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.create_email_otp_challenge(uuid, uuid, text) to service_role;
grant execute on function public.complete_email_otp_challenge(uuid, uuid, boolean, text) to service_role;

create or replace function public.is_mfa_verified()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.mfa_verified_sessions
    where user_id = auth.uid()
      and session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid
      and expires_at > now()
  );
$$;

revoke all on function public.is_mfa_verified() from public, anon;
grant execute on function public.is_mfa_verified() to authenticated, service_role;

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
  ) and public.is_mfa_verified();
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
  ) and public.is_mfa_verified();
$$;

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
