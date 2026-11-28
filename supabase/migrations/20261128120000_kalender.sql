-- Eventkalender: Tabellen, Indizes, RLS.
-- Zugriff ausschließlich über die Edge Function `kalender` (Service Role).
-- RLS ist überall aktiv und es gibt bewusst KEINE Policies: anon und
-- authenticated sehen und schreiben nichts.

create extension if not exists citext with schema extensions;

-- Mitglieder ---------------------------------------------------------------
create table public.members (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (char_length(name) between 1 and 60),
  email         extensions.citext not null unique check (char_length(email::text) <= 254),
  token         uuid not null unique default gen_random_uuid(),  -- Geräte-Token (Zugang)
  unsub_token   uuid not null unique default gen_random_uuid(),  -- nur für Abmeldelinks in Mails
  notify_email  boolean not null default true,
  notify_push   boolean not null default true,
  created_at    timestamptz not null default now()
);

-- Termine ------------------------------------------------------------------
create table public.events (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (char_length(title) between 1 and 120),
  description  text not null default '' check (char_length(description) <= 2000),
  location     text not null default '' check (char_length(location) <= 200),
  starts_at    timestamptz not null,
  ends_at      timestamptz not null,
  all_day      boolean not null default false,
  created_by   uuid not null
               constraint events_created_by_fkey references public.members(id) on delete cascade,
  sequence     integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint events_ends_after_start check (ends_at > starts_at)
);
create index events_starts_at_idx on public.events (starts_at);
create index events_created_by_idx on public.events (created_by);

-- Anmeldungen --------------------------------------------------------------
create table public.signups (
  event_id    uuid not null
              constraint signups_event_id_fkey references public.events(id) on delete cascade,
  member_id   uuid not null
              constraint signups_member_id_fkey references public.members(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (event_id, member_id)
);
create index signups_member_id_idx on public.signups (member_id);

-- Push-Abos ----------------------------------------------------------------
create table public.push_subscriptions (
  endpoint    text primary key check (char_length(endpoint) <= 1000),
  member_id   uuid not null
              constraint push_subscriptions_member_id_fkey references public.members(id) on delete cascade,
  p256dh      text not null,
  auth        text not null,
  created_at  timestamptz not null default now()
);
create index push_subscriptions_member_id_idx on public.push_subscriptions (member_id);

-- Rate-Limit (join pro E-Mail, event_create pro Mitglied) ------------------
create table public.rate_hits (
  id          bigint generated always as identity primary key,
  bucket      text not null,
  subject     text not null,
  created_at  timestamptz not null default now()
);
create index rate_hits_lookup_idx on public.rate_hits (bucket, subject, created_at);

-- RLS: aktiv, keine Policies ----------------------------------------------
alter table public.members            enable row level security;
alter table public.events             enable row level security;
alter table public.signups            enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.rate_hits          enable row level security;

-- Zusätzlich die Standard-Grants entziehen (doppelt hält besser).
revoke all on table public.members, public.events, public.signups,
                    public.push_subscriptions, public.rate_hits
  from anon, authenticated;
