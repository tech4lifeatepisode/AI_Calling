-- Telynx platform tables. New tables only: nothing used by the Retell service is changed.
-- Row level security is on with no policies, so only the service role key can read or write.

create table if not exists telnyx_conversations (
  id uuid primary key,
  channel text not null check (channel in ('whatsapp', 'web', 'phone')),
  telnyx_conversation_id text unique,
  end_user text,
  language text check (language in ('en', 'es')),
  page text,
  status text not null default 'active' check (status in ('active', 'handoff', 'closed')),
  handoff_at timestamptz,
  identity jsonb,
  session_token_hash text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now()
);
create index if not exists telnyx_conversations_end_user_idx
  on telnyx_conversations (channel, end_user, last_message_at desc);

create table if not exists telnyx_messages (
  id uuid primary key,
  conversation_id uuid not null references telnyx_conversations (id) on delete cascade,
  role text not null check (role in ('guest', 'assistant', 'team', 'event', 'card')),
  text text not null default '',
  card jsonb,
  external_id text unique,
  status text not null default 'done' check (status in ('received', 'pending', 'done', 'failed')),
  created_at timestamptz not null default now()
);
create index if not exists telnyx_messages_conversation_idx
  on telnyx_messages (conversation_id, created_at);
create index if not exists telnyx_messages_status_idx
  on telnyx_messages (status, created_at) where status in ('received', 'pending');

-- Every tool call and side effect, including blocked and simulated ones.
create table if not exists telnyx_actions (
  id uuid primary key,
  conversation_id uuid references telnyx_conversations (id) on delete set null,
  type text not null,
  status text not null check (
    status in ('pending', 'running', 'done', 'simulated', 'blocked', 'failed', 'expired')
  ),
  actor text not null default 'Cara (AI)',
  dedupe_key text unique,
  payload jsonb not null default '{}'::jsonb,
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists telnyx_actions_conversation_idx
  on telnyx_actions (conversation_id, type, created_at desc);

create table if not exists telnyx_email_codes (
  id uuid primary key,
  conversation_id uuid not null references telnyx_conversations (id) on delete cascade,
  email text not null,
  code_hash text not null,
  attempts integer not null default 0,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists telnyx_email_codes_email_idx on telnyx_email_codes (email, created_at desc);
create index if not exists telnyx_email_codes_conversation_idx
  on telnyx_email_codes (conversation_id, created_at desc);

create table if not exists telnyx_leads (
  id uuid primary key,
  conversation_id uuid references telnyx_conversations (id) on delete set null,
  details jsonb not null,
  created_at timestamptz not null default now()
);

-- Proposal PDFs behind expiring links. Only the hash of the link token is stored.
create table if not exists telnyx_files (
  token_hash text primary key,
  conversation_id uuid references telnyx_conversations (id) on delete cascade,
  filename text not null,
  content_type text not null,
  content_base64 text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists telnyx_files_expires_idx on telnyx_files (expires_at);

alter table telnyx_conversations enable row level security;
alter table telnyx_messages enable row level security;
alter table telnyx_actions enable row level security;
alter table telnyx_email_codes enable row level security;
alter table telnyx_leads enable row level security;
alter table telnyx_files enable row level security;

-- Adds one attempt and returns the new count, so parallel guesses cannot share an attempt.
create or replace function telnyx_count_code_attempt(code_id uuid)
returns integer
language sql
security invoker
set search_path = public
as $$
  update telnyx_email_codes set attempts = attempts + 1 where id = code_id returning attempts;
$$;
revoke all on function telnyx_count_code_attempt(uuid) from public, anon, authenticated;
grant execute on function telnyx_count_code_attempt(uuid) to service_role;
