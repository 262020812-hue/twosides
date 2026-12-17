-- TwoSides — Supabase (PostgreSQL) schema
-- ZERO-PERSISTENCE: there is intentionally NO messages/conversations-content
-- table. Supabase stores ONLY moderation + security metadata.
-- Chat bodies never touch this database (see docs/architecture-v2.md).
--
-- Apply in the Supabase SQL editor (project -> SQL Editor -> New query).
-- RLS is enabled on every table; the browser (anon key) gets NO access.
-- The HTTP API connects with the service role / direct connection string
-- server-side only. Never expose service-role credentials to the browser.

create extension if not exists pgcrypto;

-- ============ enums ============
do $$ begin
  create type gender as enum ('MALE','FEMALE');
exception when duplicate_object then null; end $$;
do $$ begin
  create type session_status as enum ('ACTIVE','INACTIVE','BANNED','RESTRICTED');
exception when duplicate_object then null; end $$;
do $$ begin
  create type report_status as enum ('PENDING','REVIEWED','RESOLVED','DISMISSED');
exception when duplicate_object then null; end $$;
do $$ begin
  create type ban_type as enum ('TEMPORARY','PERMANENT');
exception when duplicate_object then null; end $$;
do $$ begin
  create type ban_status as enum ('ACTIVE','EXPIRED');
exception when duplicate_object then null; end $$;
do $$ begin
  create type report_category as enum (
    'HARASSMENT','SEXUAL_HARASSMENT','THREATS','SCAMS','SPAM',
    'IMPERSONATION','SUSPECTED_UNDERAGE','OTHER');
exception when duplicate_object then null; end $$;

-- ============ users (anonymous guests; no PII beyond abuse metadata) ============
create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  gender gender not null,
  is_18_plus boolean not null,
  country_eligible boolean not null default false,
  is_banned boolean not null default false,
  ban_expires_at timestamptz,
  ban_type ban_type,
  banned_at timestamptz,
  banned_reason text,
  report_count int not null default 0
);
create index if not exists users_gender_banned_idx on public.users (gender, is_banned);
create index if not exists users_created_idx on public.users (created_at);

-- ============ sessions (token HASH only; never the raw token) ============
create table if not exists public.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  status session_status not null default 'ACTIVE',
  token_hash text unique,
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index if not exists sessions_user_status_idx on public.sessions (user_id, status);
create index if not exists sessions_token_hash_idx on public.sessions (token_hash);

-- ============ reports (metadata only; NO message bodies) ============
-- Retention: resolved reports purged after 90 days by job (see docs/security.md).
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  status report_status not null default 'PENDING',
  reporter_id uuid not null references public.users(id) on delete cascade,
  target_user_id uuid not null references public.users(id) on delete cascade,
  category report_category not null,
  description text check (char_length(description) <= 1000),
  resolved_at timestamptz,
  admin_notes text
);
create index if not exists reports_status_created_idx on public.reports (status, created_at desc);
create index if not exists reports_target_idx on public.reports (target_user_id);

-- ============ blocks ============
create table if not exists public.blocks (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid not null references public.users(id) on delete cascade,
  blocked_user_id uuid not null references public.users(id) on delete cascade,
  unique (user_id, blocked_user_id)
);
create index if not exists blocks_user_idx on public.blocks (user_id);

-- ============ bans ============
create table if not exists public.bans (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid not null references public.users(id) on delete cascade,
  type ban_type not null default 'TEMPORARY',
  status ban_status not null default 'ACTIVE',
  expires_at timestamptz,
  reason text,
  applied_by text
);
create index if not exists bans_user_status_idx on public.bans (user_id, status);

-- ============ moderation audit (no message contents) ============
create table if not exists public.mod_actions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  type text not null,
  description text,
  admin_id text,
  target_user_id uuid references public.users(id) on delete set null
);
create index if not exists mod_actions_target_idx on public.mod_actions (target_user_id, created_at desc);

-- ============ security events (auth failures etc.; no chat content) ============
create table if not exists public.security_events (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  type text not null,
  user_id uuid references public.users(id) on delete set null,
  ip_address text,
  details jsonb
);
create index if not exists security_events_type_created_idx on public.security_events (type, created_at desc);

-- ============ admins (separate from guests) ============
create table if not exists public.admins (
  id uuid primary key default gen_random_uuid(),
  email text unique not null,
  password_hash text not null,
  role text not null default 'ADMIN',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);

-- ============ Row Level Security: deny browser/anon entirely ============
-- The server-side API uses the service role (bypasses RLS) or a direct
-- Postgres connection. Anon/authenticated roles get no policies => no access.
alter table public.users enable row level security;
alter table public.sessions enable row level security;
alter table public.reports enable row level security;
alter table public.blocks enable row level security;
alter table public.bans enable row level security;
alter table public.mod_actions enable row level security;
alter table public.security_events enable row level security;
alter table public.admins enable row level security;
-- (No permissive policies are created on purpose: client access = denied.)
