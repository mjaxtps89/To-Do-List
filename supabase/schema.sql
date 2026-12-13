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

create table if not exists public.notepad_folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  parent_id uuid references public.notepad_folders(id) on delete set null,
  name text not null check (char_length(trim(name)) between 1 and 80),
  color text not null default '#77a98d',
  icon text not null default 'folder',
  is_pinned boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id)
);

alter table public.notes
  add column if not exists folder_id uuid references public.notepad_folders(id) on delete set null,
  add column if not exists category text not null default 'Personal',
  add column if not exists tags text[] not null default '{}',
  add column if not exists color text not null default '#ffffff',
  add column if not exists cover_path text,
  add column if not exists is_pinned boolean not null default false,
  add column if not exists is_favorite boolean not null default false,
  add column if not exists archived_at timestamptz,
  add column if not exists deleted_at timestamptz,
  add column if not exists viewed_at timestamptz,
  add column if not exists content_format text not null default 'markdown',
  add column if not exists checklist jsonb not null default '[]'::jsonb,
  add column if not exists linked_event_id uuid references public.calendar_events(id) on delete set null;

create table if not exists public.notepad_tags (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 40),
  color text not null default '#77a98d',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, name),
  unique (user_id, id)
);

create unique index if not exists notes_user_id_id_key
  on public.notes (user_id, id);

create table if not exists public.notepad_note_versions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  note_id uuid not null,
  title text not null,
  body text not null default '',
  content_format text not null default 'markdown',
  created_at timestamptz not null default now(),
  foreign key (user_id, note_id) references public.notes(user_id, id) on delete cascade
);

create table if not exists public.notepad_note_links (
  user_id uuid not null references auth.users(id) on delete cascade,
  from_note_id uuid not null,
  to_note_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (from_note_id, to_note_id),
  check (from_note_id <> to_note_id),
  foreign key (user_id, from_note_id) references public.notes(user_id, id) on delete cascade,
  foreign key (user_id, to_note_id) references public.notes(user_id, id) on delete cascade
);

create table if not exists public.notepad_attachments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  note_id uuid not null,
  storage_path text not null unique,
  file_name text not null,
  mime_type text not null default 'application/octet-stream',
  file_size bigint not null check (file_size >= 0),
  created_at timestamptz not null default now(),
  foreign key (user_id, note_id) references public.notes(user_id, id) on delete cascade
);

create table if not exists public.notepad_templates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 80),
  title text not null default '',
  body text not null default '',
  category text not null default 'Personal',
  content_format text not null default 'markdown',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, name)
);

create table if not exists public.notepad_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  default_view text not null default 'grid' check (default_view in ('grid', 'list')),
  default_category text not null default 'Personal',
  editor_width text not null default 'comfortable' check (editor_width in ('comfortable', 'wide')),
  preview_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

create index if not exists notes_user_updated_idx
  on public.notes (user_id, updated_at desc);
create index if not exists notes_user_folder_idx
  on public.notes (user_id, folder_id)
  where deleted_at is null;
create index if not exists notes_user_pin_idx
  on public.notes (user_id, is_pinned desc, updated_at desc)
  where deleted_at is null and archived_at is null;
create index if not exists notes_search_idx
  on public.notes using gin (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(body, '')));
create index if not exists notepad_versions_note_created_idx
  on public.notepad_note_versions (user_id, note_id, created_at desc);
create index if not exists notepad_attachments_note_idx
  on public.notepad_attachments (user_id, note_id, created_at);
create index if not exists notepad_note_links_reverse_idx
  on public.notepad_note_links (user_id, to_note_id);

insert into storage.buckets (id, name, public, file_size_limit)
values ('notepad-files', 'notepad-files', false, 20971520)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit;

drop policy if exists "Users can view their own notepad files" on storage.objects;
create policy "Users can view their own notepad files"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'notepad-files'
  and (storage.foldername(name))[1] = auth.uid()::text
  and public.is_approved()
);

drop policy if exists "Users can upload their own notepad files" on storage.objects;
create policy "Users can upload their own notepad files"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'notepad-files'
  and (storage.foldername(name))[1] = auth.uid()::text
  and public.is_approved()
);

drop policy if exists "Users can update their own notepad files" on storage.objects;
create policy "Users can update their own notepad files"
on storage.objects
for update
to authenticated
using (
  bucket_id = 'notepad-files'
  and (storage.foldername(name))[1] = auth.uid()::text
  and public.is_approved()
)
with check (
  bucket_id = 'notepad-files'
  and (storage.foldername(name))[1] = auth.uid()::text
  and public.is_approved()
);

drop policy if exists "Users can delete their own notepad files" on storage.objects;
create policy "Users can delete their own notepad files"
on storage.objects
for delete
to authenticated
using (
  bucket_id = 'notepad-files'
  and (storage.foldername(name))[1] = auth.uid()::text
  and public.is_approved()
);

create table if not exists public.flashcard_decks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 100),
  description text not null default '',
  subject text not null default '',
  category text not null default 'General',
  icon text not null default 'layers',
  color text not null default '#4c9a7d',
  is_favorite boolean not null default false,
  archived_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, name),
  unique (user_id, id)
);

create table if not exists public.flashcards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  deck_id uuid,
  question text not null,
  answer text not null,
  deck text not null default 'General',
  example text not null default '',
  explanation text not null default '',
  pronunciation text not null default '',
  image_path text,
  audio_path text,
  tags text[] not null default '{}',
  difficulty text not null default 'medium' check (difficulty in ('easy', 'medium', 'hard')),
  status text not null default 'new' check (status in ('new', 'learning', 'review', 'mastered')),
  is_favorite boolean not null default false,
  is_difficult boolean not null default false,
  position integer not null default 0,
  review_count integer not null default 0 check (review_count >= 0),
  repetitions integer not null default 0 check (repetitions >= 0),
  correct_count integer not null default 0 check (correct_count >= 0),
  incorrect_count integer not null default 0 check (incorrect_count >= 0),
  ease_factor numeric(4, 2) not null default 2.50 check (ease_factor >= 1.30),
  interval_days numeric(10, 2) not null default 0 check (interval_days >= 0),
  last_reviewed_at timestamptz,
  next_review_at timestamptz,
  archived_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.flashcards
  add column if not exists deck_id uuid,
  add column if not exists example text not null default '',
  add column if not exists explanation text not null default '',
  add column if not exists pronunciation text not null default '',
  add column if not exists image_path text,
  add column if not exists audio_path text,
  add column if not exists tags text[] not null default '{}',
  add column if not exists difficulty text not null default 'medium',
  add column if not exists status text not null default 'new',
  add column if not exists is_favorite boolean not null default false,
  add column if not exists is_difficult boolean not null default false,
  add column if not exists position integer not null default 0,
  add column if not exists review_count integer not null default 0,
  add column if not exists repetitions integer not null default 0,
  add column if not exists correct_count integer not null default 0,
  add column if not exists incorrect_count integer not null default 0,
  add column if not exists ease_factor numeric(4, 2) not null default 2.50,
  add column if not exists interval_days numeric(10, 2) not null default 0,
  add column if not exists last_reviewed_at timestamptz,
  add column if not exists next_review_at timestamptz,
  add column if not exists archived_at timestamptz,
  add column if not exists deleted_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

create unique index if not exists flashcards_user_id_id_key
  on public.flashcards (user_id, id);

create table if not exists public.flashcard_tags (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 40),
  color text not null default '#4c9a7d',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, name),
  unique (user_id, id)
);

create table if not exists public.flashcard_templates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 80),
  question text not null default '',
  answer text not null default '',
  example text not null default '',
  explanation text not null default '',
  pronunciation text not null default '',
  created_at timestamptz not null default now(),
  unique (user_id, name)
);

create table if not exists public.flashcard_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  deck_id uuid,
  mode text not null default 'standard',
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  planned_count integer not null default 0 check (planned_count >= 0),
  studied_count integer not null default 0 check (studied_count >= 0),
  correct_answers integer not null default 0 check (correct_answers >= 0),
  incorrect_answers integer not null default 0 check (incorrect_answers >= 0),
  duration_seconds integer not null default 0 check (duration_seconds >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id)
);

create table if not exists public.flashcard_reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  card_id uuid not null,
  session_id uuid not null,
  rating text not null check (rating in ('again', 'hard', 'good', 'easy')),
  was_correct boolean not null,
  response text not null default '',
  time_taken_seconds integer not null default 0 check (time_taken_seconds >= 0),
  reviewed_at timestamptz not null default now(),
  interval_days numeric(10, 2) not null default 0,
  next_review_at timestamptz,
  foreign key (user_id, card_id) references public.flashcards(user_id, id) on delete cascade,
  foreign key (user_id, session_id) references public.flashcard_sessions(user_id, id) on delete cascade
);

create table if not exists public.flashcard_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  default_mode text not null default 'standard' check (default_mode in ('standard', 'memorization', 'multiple_choice', 'written', 'true_false', 'matching')),
  default_card_count integer not null default 20 check (default_card_count between 1 and 500),
  daily_card_goal integer not null default 20 check (daily_card_goal >= 0),
  weekly_card_goal integer not null default 100 check (weekly_card_goal >= 0),
  monthly_card_goal integer not null default 400 check (monthly_card_goal >= 0),
  daily_time_goal_minutes integer not null default 15 check (daily_time_goal_minutes >= 0),
  shuffle_by_default boolean not null default true,
  auto_advance boolean not null default false,
  spaced_repetition_enabled boolean not null default true,
  review_again_minutes integer not null default 10 check (review_again_minutes between 1 and 1440),
  reminder_enabled boolean not null default false,
  reminder_time time not null default '19:00',
  theme text not null default 'system' check (theme in ('light', 'dark', 'system')),
  card_font_size integer not null default 24 check (card_font_size between 14 and 48),
  card_text_alignment text not null default 'center' check (card_text_alignment in ('left', 'center')),
  card_animation boolean not null default true,
  updated_at timestamptz not null default now()
);

alter table public.flashcard_settings
  add column if not exists weekly_card_goal integer not null default 100,
  add column if not exists monthly_card_goal integer not null default 400;

alter table public.flashcard_tags
  add column if not exists updated_at timestamptz not null default now();
alter table public.flashcard_sessions
  add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'flashcards_user_deck_fk') then
    alter table public.flashcards add constraint flashcards_user_deck_fk
      foreign key (user_id, deck_id) references public.flashcard_decks(user_id, id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'flashcard_sessions_user_deck_fk') then
    alter table public.flashcard_sessions add constraint flashcard_sessions_user_deck_fk
      foreign key (user_id, deck_id) references public.flashcard_decks(user_id, id);
  end if;
end $$;

insert into public.flashcard_decks (user_id, name, category)
select distinct user_id, left(coalesce(nullif(trim(deck), ''), 'General'), 100), 'General'
from public.flashcards
on conflict (user_id, name) do nothing;

update public.flashcards as card
set deck_id = deck_record.id,
    deck = deck_record.name
from public.flashcard_decks as deck_record
where card.user_id = deck_record.user_id
  and deck_record.name = left(coalesce(nullif(trim(card.deck), ''), 'General'), 100)
  and card.deck_id is null;

alter table public.flashcards alter column deck_id set not null;

create index if not exists flashcards_user_deck_position_idx
  on public.flashcards (user_id, deck_id, position, created_at);
create index if not exists flashcards_user_due_idx
  on public.flashcards (user_id, next_review_at)
  where deleted_at is null and archived_at is null;
create index if not exists flashcards_search_idx
  on public.flashcards using gin (to_tsvector('simple', question || ' ' || answer || ' ' || example || ' ' || explanation));
create index if not exists flashcard_reviews_user_date_idx
  on public.flashcard_reviews (user_id, reviewed_at desc);
create index if not exists flashcard_reviews_card_date_idx
  on public.flashcard_reviews (user_id, card_id, reviewed_at desc);
alter table public.flashcard_reviews alter column session_id set not null;
create unique index if not exists flashcard_reviews_session_card_key
  on public.flashcard_reviews (user_id, session_id, card_id);
create index if not exists flashcard_sessions_user_date_idx
  on public.flashcard_sessions (user_id, started_at desc);

drop function if exists public.record_flashcard_review(uuid, uuid, text, text, integer, integer);
drop function if exists public.record_flashcard_review(uuid, uuid, text, text, integer, integer, boolean);
create function public.record_flashcard_review(
  p_card_id uuid,
  p_session_id uuid,
  p_rating text,
  p_response text default '',
  p_time_taken_seconds integer default 0,
  p_review_again_minutes integer default 10,
  p_spaced_repetition_enabled boolean default true
)
returns table(card jsonb, review jsonb, session jsonb)
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  card_row public.flashcards%rowtype;
  review_row public.flashcard_reviews%rowtype;
  session_row public.flashcard_sessions%rowtype;
  next_interval numeric(10, 2);
  next_ease numeric(4, 2);
  next_repetitions integer;
  next_status text;
  next_due timestamptz;
  was_correct boolean;
begin
  if current_user_id is null or not public.is_approved() then
    raise exception 'Approved sign-in required';
  end if;
  if p_rating not in ('again', 'hard', 'good', 'easy') then
    raise exception 'Unsupported flashcard rating';
  end if;
  if p_session_id is null or not exists (
    select 1 from public.flashcard_sessions
    where id = p_session_id and user_id = current_user_id
  ) then
    raise exception 'Study session not found';
  end if;

  select * into card_row
  from public.flashcards
  where id = p_card_id and user_id = current_user_id and deleted_at is null
  for update;
  if not found then
    raise exception 'Flashcard not found';
  end if;
  select * into review_row
  from public.flashcard_reviews
  where user_id = current_user_id and session_id = p_session_id and card_id = p_card_id;
  if found then
    select * into session_row
    from public.flashcard_sessions
    where id = p_session_id and user_id = current_user_id;
    return query select to_jsonb(card_row), to_jsonb(review_row), to_jsonb(session_row);
    return;
  end if;

  if p_rating = 'again' then
    next_interval := greatest(1, least(coalesce(p_review_again_minutes, 10), 1440))::numeric / 1440;
    next_ease := greatest(1.30, card_row.ease_factor - 0.20);
    next_repetitions := 0;
    next_due := now() + make_interval(secs => (next_interval * 86400)::double precision);
  else
    next_repetitions := card_row.repetitions + 1;
    if p_rating = 'hard' then
      next_interval := greatest(1, card_row.interval_days * 1.20);
      next_ease := greatest(1.30, card_row.ease_factor - 0.15);
    elsif p_rating = 'easy' then
      next_interval := case when card_row.repetitions = 0 then 4 else greatest(1, card_row.interval_days * card_row.ease_factor * 1.30) end;
      next_ease := card_row.ease_factor + 0.15;
    else
      next_interval := case
        when card_row.repetitions = 0 then 1
        when card_row.repetitions = 1 then 6
        else greatest(1, card_row.interval_days * card_row.ease_factor)
      end;
      next_ease := card_row.ease_factor;
    end if;
    next_due := now() + make_interval(secs => (next_interval * 86400)::double precision);
  end if;

  was_correct := p_rating <> 'again';
  if not coalesce(p_spaced_repetition_enabled, true) then
    next_interval := 0;
    next_due := null;
  end if;
  next_status := case
    when not was_correct then 'learning'
    when not coalesce(p_spaced_repetition_enabled, true) then 'review'
    when next_repetitions >= 3 and next_interval >= 21 then 'mastered'
    when next_interval < 3 then 'learning'
    else 'review'
  end;

  insert into public.flashcard_reviews (
    user_id, card_id, session_id, rating, was_correct, response,
    time_taken_seconds, interval_days, next_review_at
  )
  values (
    current_user_id, p_card_id, p_session_id, p_rating, was_correct,
    coalesce(p_response, ''), greatest(0, coalesce(p_time_taken_seconds, 0)),
    next_interval, next_due
  )
  returning * into review_row;

  update public.flashcards
  set interval_days = next_interval,
      ease_factor = next_ease,
      repetitions = next_repetitions,
      review_count = review_count + 1,
      correct_count = correct_count + case when was_correct then 1 else 0 end,
      incorrect_count = incorrect_count + case when was_correct then 0 else 1 end,
      difficulty = case when p_rating = 'again' then 'hard' when p_rating = 'easy' then 'easy' when p_rating = 'hard' then 'hard' else 'medium' end,
      is_difficult = p_rating in ('again', 'hard'),
      status = next_status,
      last_reviewed_at = now(),
      next_review_at = next_due,
      updated_at = now()
  where id = p_card_id and user_id = current_user_id
  returning * into card_row;

  update public.flashcard_sessions
  set studied_count = studied_count + 1,
      correct_answers = correct_answers + case when was_correct then 1 else 0 end,
      incorrect_answers = incorrect_answers + case when was_correct then 0 else 1 end,
      updated_at = now()
  where id = p_session_id and user_id = current_user_id;
  select * into session_row
  from public.flashcard_sessions
  where id = p_session_id and user_id = current_user_id;

  return query select to_jsonb(card_row), to_jsonb(review_row), to_jsonb(session_row);
end;
$$;

revoke all on function public.record_flashcard_review(uuid, uuid, text, text, integer, integer, boolean) from public, anon;
grant execute on function public.record_flashcard_review(uuid, uuid, text, text, integer, integer, boolean) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit)
values ('flashcard-media', 'flashcard-media', false, 10485760)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit;

drop policy if exists "Users can view their own flashcard media" on storage.objects;
create policy "Users can view their own flashcard media"
on storage.objects for select to authenticated
using (bucket_id = 'flashcard-media' and (storage.foldername(name))[1] = auth.uid()::text and public.is_approved());

drop policy if exists "Users can upload their own flashcard media" on storage.objects;
create policy "Users can upload their own flashcard media"
on storage.objects for insert to authenticated
with check (bucket_id = 'flashcard-media' and (storage.foldername(name))[1] = auth.uid()::text and public.is_approved());

drop policy if exists "Users can delete their own flashcard media" on storage.objects;
create policy "Users can delete their own flashcard media"
on storage.objects for delete to authenticated
using (bucket_id = 'flashcard-media' and (storage.foldername(name))[1] = auth.uid()::text and public.is_approved());

grant select, insert, update, delete on public.budget_entries, public.budget_categories, public.calendar_events, public.calendar_categories, public.calendar_tasks, public.calendar_reminders, public.calendar_time_blocks, public.calendar_event_exceptions, public.calendar_task_exceptions, public.calendar_settings, public.notes, public.notepad_folders, public.notepad_tags, public.notepad_note_links, public.notepad_note_versions, public.notepad_attachments, public.notepad_templates, public.notepad_settings, public.flashcards, public.flashcard_decks, public.flashcard_tags, public.flashcard_templates, public.flashcard_sessions, public.flashcard_reviews, public.flashcard_settings to authenticated;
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
    'notepad_folders',
    'notepad_tags',
    'notepad_note_links',
    'notepad_note_versions',
    'notepad_attachments',
    'notepad_templates',
    'notepad_settings',
    'flashcards',
    'flashcard_decks',
    'flashcard_tags',
    'flashcard_templates',
    'flashcard_sessions',
    'flashcard_reviews',
    'flashcard_settings'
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
