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

-- Profiles store app access status. The configured super-admin account is approved automatically.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text unique,
  username text,
  display_name text not null default '',
  birthday date,
  role text not null default 'user' check (role in ('user', 'super_admin')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now()
);

alter table public.profiles
  add column if not exists username text,
  add column if not exists display_name text not null default '',
  add column if not exists birthday date;

drop trigger if exists protect_last_approved_admin on public.profiles;
alter table public.profiles
  drop constraint if exists profiles_role_check;

update public.profiles
set role = case
      when lower(coalesce(email, '')) = 'zmyujatawng@gmail.com' then 'super_admin'
      else 'user'
    end,
    status = case
      when lower(coalesce(email, '')) = 'zmyujatawng@gmail.com' then 'approved'
      else status
    end
where role in ('admin', 'super_admin')
   or lower(coalesce(email, '')) = 'zmyujatawng@gmail.com';

alter table public.profiles
  add constraint profiles_role_check
  check (role in ('user', 'super_admin'));
alter table public.profiles
  drop constraint if exists profiles_super_admin_email_check;
alter table public.profiles
  add constraint profiles_super_admin_email_check
  check (role <> 'super_admin' or lower(coalesce(email, '')) = 'zmyujatawng@gmail.com');

create unique index if not exists profiles_single_super_admin_idx
  on public.profiles (role)
  where role = 'super_admin';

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
    case when lower(new.email) = 'zmyujatawng@gmail.com' then 'super_admin' else 'user' end,
    case when lower(new.email) = 'zmyujatawng@gmail.com' then 'approved' else 'pending' end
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

  if old.role = 'super_admin' then
    if tg_op = 'DELETE' then
      raise exception 'The super admin cannot be deleted.';
    end if;

    if new.role <> 'super_admin' or new.status <> 'approved' then
      raise exception 'The super admin must remain approved.';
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

-- Helper: true when the current user is the approved super admin.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and role = 'super_admin'
      and status = 'approved'
      and lower(email) = 'zmyujatawng@gmail.com'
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
  source text not null default '',
  spent_on date not null default current_date,
  currency text not null default 'MMK',
  created_at timestamptz not null default now()
);

alter table public.budget_entries
  add column if not exists title text not null default '',
  add column if not exists subcategory text not null default '',
  add column if not exists source text not null default '',
  add column if not exists payment_method text not null default '',
  add column if not exists tags text[] not null default '{}',
  add column if not exists currency text not null default 'USD';

update public.budget_entries
set title = coalesce(nullif(title, ''), nullif(description, ''), category)
where title = '';

alter table public.budget_entries
  alter column currency set default 'MMK';
create index if not exists budget_entries_user_spent_on_idx
  on public.budget_entries (user_id, spent_on desc);

create table if not exists public.budget_categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('income', 'expense')),
  name text not null check (length(btrim(name)) between 1 and 60),
  parent_name text not null default '',
  icon text not null default '',
  color text not null default '#6486b2',
  enabled boolean not null default true,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, kind, parent_name, name)
);

create or replace function public.budget_category_rename_children()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.name is distinct from new.name and old.parent_name = '' then
    update public.budget_categories
    set parent_name = new.name
    where user_id = new.user_id
      and kind = new.kind
      and parent_name = old.name;
  end if;
  return new;
end;
$$;

drop trigger if exists budget_category_rename_children on public.budget_categories;
create trigger budget_category_rename_children
after update of name on public.budget_categories
for each row execute function public.budget_category_rename_children();
revoke all on function public.budget_category_rename_children() from public, anon, authenticated;

create table if not exists public.budget_monthly_limits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category text not null,
  month_start date not null,
  amount numeric(12, 2) not null check (amount > 0),
  currency text not null default 'MMK',
  created_at timestamptz not null default now(),
  constraint budget_monthly_limits_user_category_month_currency_key
    unique (user_id, category, month_start, currency)
);

alter table public.budget_monthly_limits
  add column if not exists currency text not null default 'USD';
alter table public.budget_monthly_limits
  alter column currency set default 'MMK';
alter table public.budget_monthly_limits
  drop constraint if exists budget_monthly_limits_user_id_category_month_start_key;
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.budget_monthly_limits'::regclass
      and conname = 'budget_monthly_limits_user_category_month_currency_key'
  ) then
    alter table public.budget_monthly_limits
      add constraint budget_monthly_limits_user_category_month_currency_key
      unique (user_id, category, month_start, currency);
  end if;
end $$;

create table if not exists public.budget_savings_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  target_amount numeric(12, 2) not null check (target_amount > 0),
  saved_amount numeric(12, 2) not null default 0 check (saved_amount >= 0),
  target_date date,
  currency text not null default 'MMK',
  created_at timestamptz not null default now()
);

alter table public.budget_savings_goals
  add column if not exists currency text not null default 'USD';
alter table public.budget_savings_goals
  alter column currency set default 'MMK';

create table if not exists public.budget_recurring (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('income', 'expense')),
  amount numeric(12, 2) not null check (amount > 0),
  category text not null,
  description text not null default '',
  source text not null default '',
  frequency text not null check (frequency in ('weekly', 'monthly', 'yearly')),
  next_due_on date not null,
  active boolean not null default true,
  currency text not null default 'MMK',
  created_at timestamptz not null default now()
);

alter table public.budget_recurring
  add column if not exists title text not null default '',
  add column if not exists subcategory text not null default '',
  add column if not exists source text not null default '',
  add column if not exists payment_method text not null default '',
  add column if not exists tags text[] not null default '{}',
  add column if not exists currency text not null default 'USD';
alter table public.budget_recurring
  alter column currency set default 'MMK';
create index if not exists budget_recurring_due_idx
  on public.budget_recurring (user_id, next_due_on)
  where active;

create table if not exists public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  description text not null default '',
  event_date date not null,
  start_time time,
  created_at timestamptz not null default now()
);

alter table public.calendar_events
  add column if not exists end_date date,
  add column if not exists end_time time,
  add column if not exists all_day boolean not null default false,
  add column if not exists category text not null default 'Other',
  add column if not exists color text not null default '#9b84ea',
  add column if not exists priority text not null default 'medium',
  add column if not exists status text not null default 'scheduled',
  add column if not exists location text not null default '',
  add column if not exists timezone text not null default 'UTC',
  add column if not exists recurrence jsonb not null default '{"frequency":"none","interval":1,"weekdays":[]}'::jsonb,
  add column if not exists reminder_minutes integer[] not null default '{}',
  add column if not exists series_id uuid,
  add column if not exists participants jsonb not null default '[]'::jsonb,
  add column if not exists attachments jsonb not null default '[]'::jsonb,
  add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'calendar_events_priority_check' and conrelid = 'public.calendar_events'::regclass) then
    alter table public.calendar_events
      add constraint calendar_events_priority_check
      check (priority in ('critical', 'high', 'medium', 'low'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'calendar_events_status_check' and conrelid = 'public.calendar_events'::regclass) then
    alter table public.calendar_events
      add constraint calendar_events_status_check
      check (status in ('scheduled', 'confirmed', 'completed', 'cancelled', 'rescheduled'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'calendar_events_end_date_check' and conrelid = 'public.calendar_events'::regclass) then
    alter table public.calendar_events
      add constraint calendar_events_end_date_check
      check (end_date is null or end_date >= event_date);
  end if;
end $$;

create table if not exists public.calendar_categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  color text not null default '#9b84ea',
  icon text not null default '',
  enabled boolean not null default true,
  is_default boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (user_id, name)
);

create table if not exists public.calendar_tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  description text not null default '',
  category text not null default 'Personal',
  start_date date,
  due_date date,
  start_time time,
  estimated_duration_minutes integer,
  priority text not null default 'medium' check (priority in ('critical', 'high', 'medium', 'low')),
  status text not null default 'not_started' check (status in ('not_started', 'in_progress', 'on_hold', 'completed', 'cancelled')),
  checklist jsonb not null default '[]'::jsonb,
  related_event_id uuid references public.calendar_events(id) on delete set null,
  recurrence jsonb not null default '{"frequency":"none","interval":1,"weekdays":[]}'::jsonb,
  reminder_minutes integer[] not null default '{}',
  assigned_person text not null default '',
  notes text not null default '',
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.calendar_reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_id uuid references public.calendar_events(id) on delete cascade,
  task_id uuid references public.calendar_tasks(id) on delete cascade,
  occurrence_date date,
  minutes_before integer not null default 0 check (minutes_before >= 0),
  remind_at timestamptz not null,
  channel text not null default 'in_app' check (channel in ('in_app', 'browser')),
  status text not null default 'pending' check (status in ('pending', 'snoozed', 'delivered', 'read', 'cancelled')),
  snoozed_until timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  constraint calendar_reminders_one_target check ((event_id is not null and task_id is null) or (event_id is null and task_id is not null))
);

create table if not exists public.calendar_time_blocks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  description text not null default '',
  category text not null default 'Personal',
  start_at timestamptz not null,
  end_at timestamptz not null,
  event_id uuid references public.calendar_events(id) on delete set null,
  task_id uuid references public.calendar_tasks(id) on delete set null,
  is_break boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_at > start_at)
);

create table if not exists public.calendar_event_exceptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_id uuid not null references public.calendar_events(id) on delete cascade,
  occurrence_date date not null,
  exception_type text not null check (exception_type in ('cancelled', 'override')),
  override_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (event_id, occurrence_date)
);

create table if not exists public.calendar_task_exceptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  task_id uuid not null references public.calendar_tasks(id) on delete cascade,
  occurrence_date date not null,
  exception_type text not null check (exception_type in ('cancelled', 'override')),
  override_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (task_id, occurrence_date)
);

create table if not exists public.calendar_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  first_day_of_week integer not null default 0 check (first_day_of_week between 0 and 6),
  default_view text not null default 'month' check (default_view in ('day', 'week', 'workweek', 'month', 'year', 'agenda')),
  time_format text not null default '12h' check (time_format in ('12h', '24h')),
  timezone text not null default 'UTC',
  default_event_duration integer not null default 60 check (default_event_duration between 5 and 1440),
  default_reminder_minutes integer not null default 15 check (default_reminder_minutes >= 0),
  show_weekends boolean not null default true,
  working_hours_start time not null default '09:00',
  working_hours_end time not null default '17:00',
  theme text not null default 'system' check (theme in ('light', 'dark', 'system')),
  updated_at timestamptz not null default now()
);

create index if not exists calendar_events_user_date_idx
  on public.calendar_events (user_id, event_date);
create index if not exists calendar_tasks_user_due_idx
  on public.calendar_tasks (user_id, due_date, status);
create index if not exists calendar_reminders_user_due_idx
  on public.calendar_reminders (user_id, remind_at)
  where status in ('pending', 'snoozed');
create index if not exists calendar_time_blocks_user_start_idx
  on public.calendar_time_blocks (user_id, start_at);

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

grant select, insert, update, delete on public.budget_entries, public.budget_categories, public.calendar_events, public.calendar_categories, public.calendar_tasks, public.calendar_reminders, public.calendar_time_blocks, public.calendar_event_exceptions, public.calendar_task_exceptions, public.calendar_settings, public.notes, public.flashcards to authenticated;
grant select, insert, update, delete on public.budget_monthly_limits, public.budget_savings_goals, public.budget_recurring to authenticated;

do $$
declare
  table_name text;
  policy_name text;
begin
  foreach table_name in array array[
    'budget_entries',
    'budget_categories',
    'budget_monthly_limits',
    'budget_savings_goals',
    'budget_recurring',
    'calendar_events',
    'calendar_categories',
    'calendar_tasks',
    'calendar_reminders',
    'calendar_time_blocks',
    'calendar_event_exceptions',
    'calendar_task_exceptions',
    'calendar_settings',
    'notes',
    'flashcards'
  ]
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

drop function if exists public.process_due_budget_recurring();
create function public.process_due_budget_recurring()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  schedule public.budget_recurring%rowtype;
  due_on date;
  catch_up_count integer;
begin
  if auth.uid() is null or not public.is_approved() then
    raise exception 'Approved sign-in required';
  end if;

  for schedule in
    select *
    from public.budget_recurring
    where user_id = auth.uid()
      and active
      and next_due_on <= current_date
    for update
  loop
    due_on := schedule.next_due_on;
    catch_up_count := 0;

    while due_on <= current_date and catch_up_count < 120 loop
      insert into public.budget_entries (
        user_id, kind, amount, category, subcategory, title, description, source,
        payment_method, tags, currency, spent_on
      )
      values (
        schedule.user_id, schedule.kind, schedule.amount, schedule.category,
        schedule.subcategory, coalesce(nullif(schedule.title, ''), nullif(schedule.description, ''), schedule.category),
        schedule.description, schedule.source, schedule.payment_method, schedule.tags, schedule.currency, due_on
      );

      due_on := case schedule.frequency
        when 'weekly' then (due_on + interval '1 week')::date
        when 'monthly' then (due_on + interval '1 month')::date
        else (due_on + interval '1 year')::date
      end;
      catch_up_count := catch_up_count + 1;
    end loop;

    update public.budget_recurring
    set next_due_on = due_on
    where id = schedule.id;
  end loop;

end;
$$;

revoke all on function public.process_due_budget_recurring() from public, anon;
grant execute on function public.process_due_budget_recurring() to authenticated;
