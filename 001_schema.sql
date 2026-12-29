-- BloodHub Chitral production database baseline.
-- Run this entire file in Supabase SQL Editor for a new project.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null check (char_length(full_name) between 2 and 90),
  phone text not null,
  blood_group text not null check (blood_group in ('O-','O+','A-','A+','B-','B+','AB-','AB+')),
  city text not null default 'Chitral' check (char_length(city) between 2 and 80),
  area text not null check (char_length(area) between 1 and 100),
  latitude double precision check (latitude between -90 and 90),
  longitude double precision check (longitude between -180 and 180),
  available boolean not null default false,
  donor_visible boolean not null default false,
  sms_alert_consent boolean not null default false,
  last_donation_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not available or donor_visible)
);

create table if not exists public.blood_requests (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references public.profiles(id) on delete restrict,
  patient_name text not null,
  blood_group text not null check (blood_group in ('O-','O+','A-','A+','B-','B+','AB-','AB+')),
  units integer not null default 1 check (units between 1 and 10),
  hospital text not null check (char_length(hospital) between 2 and 160),
  city text not null default 'Chitral' check (char_length(city) between 2 and 80),
  area text not null check (char_length(area) between 1 and 100),
  contact_phone text not null,
  latitude double precision check (latitude between -90 and 90),
  longitude double precision check (longitude between -180 and 180),
  needed_by timestamptz not null,
  notes text check (notes is null or char_length(notes) <= 700),
  status text not null default 'open' check (status in ('open','matched','fulfilled','cancelled')),
  matched_donor_id uuid references public.profiles(id) on delete set null,
  recommended_donor_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  request_id uuid references public.blood_requests(id) on delete cascade,
  type text not null check (type in ('blood_match','donor_accepted','request_closed')),
  status text not null default 'pending' check (status in ('pending','accepted','declined','expired','read')),
  title text not null check (char_length(title) between 2 and 120),
  body text not null check (char_length(body) between 2 and 300),
  created_at timestamptz not null default now(),
  unique (recipient_id, request_id, type)
);

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique,
  subscription jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists profiles_donor_search_idx on public.profiles (city, available, donor_visible, blood_group);
create index if not exists requests_open_city_idx on public.blood_requests (city, status, needed_by);
create index if not exists requests_owner_idx on public.blood_requests (created_by, created_at desc);
create index if not exists notifications_recipient_idx on public.notifications (recipient_id, created_at desc);
create index if not exists notifications_request_idx on public.notifications (request_id, status);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

-- updated_at maintenance
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists requests_set_updated_at on public.blood_requests;
create trigger requests_set_updated_at before update on public.blood_requests
for each row execute function public.set_updated_at();

-- Preliminary red-cell ABO/Rh compatibility. This does not replace a blood-bank crossmatch.
create or replace function public.is_red_cell_compatible(p_donor_group text, p_recipient_group text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select case p_recipient_group
    when 'O-' then p_donor_group = 'O-'
    when 'O+' then p_donor_group in ('O-', 'O+')
    when 'A-' then p_donor_group in ('O-', 'A-')
    when 'A+' then p_donor_group in ('O-', 'O+', 'A-', 'A+')
    when 'B-' then p_donor_group in ('O-', 'B-')
    when 'B+' then p_donor_group in ('O-', 'O+', 'B-', 'B+')
    when 'AB-' then p_donor_group in ('O-', 'A-', 'B-', 'AB-')
    when 'AB+' then p_donor_group in ('O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+')
    else false
  end;
$$;

-- One donor can accept a request only once; row locks prevent two donors winning simultaneously.
create or replace function public.accept_blood_request(p_notification_id uuid, p_donor_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request_id uuid;
  v_owner_id uuid;
  v_status text;
  v_hospital text;
  v_donor_group text;
  v_recipient_group text;
  v_donor_available boolean;
  v_donor_visible boolean;
begin
  select n.request_id into v_request_id
  from public.notifications n
  where n.id = p_notification_id
    and n.recipient_id = p_donor_id
    and n.type = 'blood_match'
    and n.status = 'pending'
  for update;

  if v_request_id is null then
    return jsonb_build_object('ok', false, 'reason', 'notification_not_pending');
  end if;

  select r.created_by, r.status, r.hospital, r.blood_group
    into v_owner_id, v_status, v_hospital, v_recipient_group
  from public.blood_requests r
  where r.id = v_request_id
  for update;

  if v_status is distinct from 'open' then
    update public.notifications set status = 'expired' where id = p_notification_id;
    return jsonb_build_object('ok', false, 'reason', 'request_no_longer_open');
  end if;

  select p.blood_group, p.available, p.donor_visible
    into v_donor_group, v_donor_available, v_donor_visible
  from public.profiles p where p.id = p_donor_id for update;

  if v_donor_group is null or not coalesce(v_donor_available, false) or not coalesce(v_donor_visible, false)
     or not public.is_red_cell_compatible(v_donor_group, v_recipient_group) then
    update public.notifications set status = 'expired' where id = p_notification_id;
    return jsonb_build_object('ok', false, 'reason', 'donor_no_longer_available_or_compatible');
  end if;

  update public.profiles set available = false where id = p_donor_id;

  update public.blood_requests
    set status = 'matched', matched_donor_id = p_donor_id
    where id = v_request_id;

  update public.notifications set status = 'accepted' where id = p_notification_id;

  insert into public.notifications (recipient_id, actor_id, request_id, type, status, title, body)
  values (v_owner_id, p_donor_id, v_request_id, 'donor_accepted', 'pending',
          'A donor has accepted', 'A compatible donor has responded to your blood request.');

  update public.notifications
    set status = 'expired',
        body = 'This request has already been matched with another donor.'
    where request_id = v_request_id
      and type = 'blood_match'
      and recipient_id <> p_donor_id
      and status = 'pending';

  return jsonb_build_object('ok', true, 'request_id', v_request_id, 'patient_id', v_owner_id, 'hospital', v_hospital);
end;
$$;

revoke all on function public.accept_blood_request(uuid, uuid) from public, anon, authenticated;
grant execute on function public.accept_blood_request(uuid, uuid) to service_role;

-- Row-level security: the browser can only read its own private records.
-- All cross-user matching and writes are performed by the authenticated server API.
alter table public.profiles enable row level security;
alter table public.blood_requests enable row level security;
alter table public.notifications enable row level security;
alter table public.push_subscriptions enable row level security;

-- The browser is not permitted to write profiles, requests or subscriptions directly.
-- All such operations pass through the authenticated server API. Realtime users can
-- only SELECT their own notification rows under the recipient RLS policy below.
revoke all on table public.profiles, public.blood_requests, public.notifications, public.push_subscriptions from anon, authenticated;
grant all on table public.profiles, public.blood_requests, public.notifications, public.push_subscriptions to service_role;
grant select on table public.notifications to authenticated;

drop policy if exists "profiles_read_own" on public.profiles;
create policy "profiles_read_own" on public.profiles for select to authenticated using (id = auth.uid());
drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles for insert to authenticated with check (id = auth.uid());
drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "requests_read_own" on public.blood_requests;
create policy "requests_read_own" on public.blood_requests for select to authenticated using (created_by = auth.uid());
drop policy if exists "requests_insert_own" on public.blood_requests;
create policy "requests_insert_own" on public.blood_requests for insert to authenticated with check (created_by = auth.uid());
drop policy if exists "requests_update_own" on public.blood_requests;
create policy "requests_update_own" on public.blood_requests for update to authenticated using (created_by = auth.uid()) with check (created_by = auth.uid());

drop policy if exists "notifications_read_recipient" on public.notifications;
create policy "notifications_read_recipient" on public.notifications for select to authenticated using (recipient_id = auth.uid());

drop policy if exists "push_read_own" on public.push_subscriptions;
create policy "push_read_own" on public.push_subscriptions for select to authenticated using (user_id = auth.uid());

-- Supabase Realtime: only the current recipient can see their notification rows under RLS.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications'
  ) then
    alter publication supabase_realtime add table public.notifications;
  end if;
end;
$$;

-- Do not make profiles/requests publicly readable. Cross-user views are served by the API,
-- which omits phone numbers until the relevant donor accepts a request.
