-- Baton schema. The rules that must never break live here, not only in the app code.
create extension if not exists btree_gist;

create table users (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 60),
  email text unique,                      -- null only for demo people
  created_at timestamptz not null default now()
);

create table sessions (
  token_hash text primary key,            -- the raw token exists only in the cookie
  user_id uuid not null references users on delete cascade,
  expires_at timestamptz not null
);

create table clubs (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 2 and 60),
  invite_code text not null unique,
  is_demo boolean not null default false,
  demo_ip_hash text,
  created_at timestamptz not null default now()
);

create table members (
  club_id uuid not null references clubs on delete cascade,
  user_id uuid not null references users on delete cascade,
  role text not null default 'member' check (role in ('member', 'manager')),
  active boolean not null default true,
  primary key (club_id, user_id)
);
create index on members (user_id);

create table items (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references clubs on delete cascade,
  name text not null check (length(name) between 2 and 80),
  sticker text not null unique,           -- printed on the item; identifies it, never moves it
  parts text[] not null default '{}',
  status text not null default 'active' check (status in ('active', 'missing', 'retired')),
  created_at timestamptz not null default now()
);
create index on items (club_id);

-- Photos are evidence: compressed in the browser, deleted by the sweep after 180 days.
create table photos (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references clubs on delete cascade,
  uploaded_by uuid references users on delete set null,
  bytes bytea not null check (octet_length(bytes) <= 600000),
  created_at timestamptz not null default now()
);

-- Who is responsible, and when. holder_id null means the club store.
create table custody (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items on delete cascade,
  holder_id uuid references users on delete cascade,
  how text not null check (how in ('added', 'signed', 'late', 'manager')),
  due_at timestamptz,
  started_at timestamptz not null default clock_timestamp(),
  ended_at timestamptz,
  check (ended_at is null or ended_at >= started_at),
  -- THE rule: an item can never have two responsible holders at the same instant.
  constraint one_holder_at_a_time
    exclude using gist (item_id with =, tstzrange(started_at, ended_at) with &&)
);
create index on custody (holder_id) where ended_at is null;

create table handovers (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items on delete cascade,
  custody_id uuid not null references custody on delete cascade, -- the turn being handed on
  created_by uuid not null references users on delete cascade,
  to_store boolean not null default false,
  to_user uuid references users on delete cascade,               -- whoever scanned
  status text not null default 'offered'
    check (status in ('offered', 'claimed', 'accepted', 'refused', 'cancelled', 'expired')),
  code text not null,
  expires_at timestamptz not null,        -- of the code while offered, of the inspection once claimed
  condition text check (condition in ('good', 'damaged')),
  note text,
  photo_id uuid references photos on delete set null,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create unique index one_open_handover on handovers (item_id) where status in ('offered', 'claimed');
create unique index one_accept_per_turn on handovers (custody_id) where status = 'accepted';
create unique index open_code on handovers (code) where status = 'offered';

-- "It changed hands but nobody signed." The other person confirms, or a manager decides.
create table claims (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items on delete cascade,
  custody_id uuid not null references custody on delete cascade,
  from_user uuid not null references users on delete cascade,
  to_user uuid references users on delete cascade,               -- null: left at the store
  filed_by uuid not null references users on delete cascade,
  happened_at timestamptz not null,       -- what the person says
  note text,
  status text not null default 'open'
    check (status in ('open', 'denied', 'confirmed', 'upheld', 'rejected', 'withdrawn', 'void')),
  decided_by uuid references users on delete set null,
  decision_note text,
  created_at timestamptz not null default now(),                 -- what the server knows
  decided_at timestamptz,
  check (to_user is distinct from from_user)
);
create unique index one_holder_claim on claims (item_id)
  where status in ('open', 'denied') and filed_by = from_user;
create unique index one_receiver_claim on claims (item_id, filed_by)
  where status in ('open', 'denied') and filed_by <> from_user;

create table bookings (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items on delete cascade,
  user_id uuid not null references users on delete cascade,
  during tstzrange not null check (not isempty(during) and not lower_inf(during) and not upper_inf(during)),
  status text not null default 'booked'
    check (status in ('booked', 'collected', 'done', 'cancelled', 'no_show', 'unavailable')),
  created_at timestamptz not null default now(),
  -- Two people can never hold overlapping bookings. [start, end) lets back-to-back slots touch.
  constraint no_double_booking
    exclude using gist (item_id with =, during with &&) where (status in ('booked', 'collected'))
);
create index on bookings (user_id);

create table issues (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items on delete cascade,
  kind text not null check (kind in ('missing_part', 'damage')),
  part text,
  note text,
  photo_id uuid references photos on delete set null,
  custody_id uuid not null references custody on delete cascade, -- the turn it is recorded against
  reported_by uuid not null references users on delete cascade,
  after_acceptance boolean not null default false,
  reply text,                             -- the other side of the story
  status text not null default 'open' check (status in ('open', 'resolved')),
  resolution text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  check ((kind = 'missing_part') = (part is not null))
);
create unique index one_open_missing_part on issues (item_id, part) where status = 'open' and kind = 'missing_part';

create table events (
  id bigint generated always as identity primary key,
  club_id uuid not null references clubs on delete cascade,
  item_id uuid references items on delete cascade,
  actor_id uuid references users on delete set null,             -- null: the system
  subject_id uuid references users on delete set null,
  kind text not null,
  note text,
  at timestamptz not null default clock_timestamp()
);
create index on events (item_id, id desc);
create index on events (club_id, id desc);

-- History is append-only for real clubs. Demo clubs may be deleted whole when they expire.
create function events_are_permanent() returns trigger language plpgsql as $$
begin
  if exists (select from clubs where id = old.club_id and not is_demo) then
    raise exception 'history cannot be changed';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger events_are_permanent before update or delete on events
  for each row execute function events_are_permanent();

-- The inbox is the truth. Push is a best-effort copy, sent after commit (pushed_at = attempted).
create table notices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  club_id uuid not null references clubs on delete cascade,
  item_id uuid references items on delete cascade,
  body text not null,
  link text not null,
  dedupe text unique,                     -- makes reminders safe to compute repeatedly
  created_at timestamptz not null default clock_timestamp(),
  read_at timestamptz,
  pushed_at timestamptz
);
create index on notices (user_id, created_at desc);
create index on notices (created_at) where pushed_at is null;

create table push_subs (
  endpoint text primary key,
  user_id uuid not null references users on delete cascade,
  p256dh text not null,
  auth text not null
);
create index on push_subs (user_id);
