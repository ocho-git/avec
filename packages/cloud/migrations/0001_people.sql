-- Who may open which canvas, and which Macs host lanes for whom. The canvas's own content is not here:
-- that is the log in each canvas's room.

create table people (
  id text primary key,
  -- Firebase's id for the person: the same whichever way they sign in.
  firebase_uid text not null unique,
  email text,
  name text not null,
  created_at integer not null
);

create table canvases (
  id text primary key,
  name text not null,
  owner text not null references people (id),
  created_at integer not null
);

create table members (
  canvas text not null references canvases (id),
  person text not null references people (id),
  role text not null check (role in ('owner', 'member')),
  created_at integer not null,
  primary key (canvas, person)
);
create index members_by_person on members (person);

-- An invite is for one email address. Only its hash is kept; the link itself is shown once.
create table invites (
  code_hash text primary key,
  canvas text not null references canvases (id),
  email text not null,
  created_by text not null references people (id),
  expires_at integer not null,
  used_by text references people (id),
  used_at integer
);

-- A Mac that hosts lanes. It proves itself with a secret of its own, kept here only as a hash.
create table hosts (
  id text primary key,
  person text not null references people (id),
  canvas text not null references canvases (id),
  name text not null,
  token_hash text not null unique,
  created_at integer not null,
  revoked_at integer
);

-- Linking a Mac: the daemon asks, its owner approves in a signed-in browser, the daemon collects its secret once.
create table links (
  device_hash text primary key,
  user_code text not null unique,
  host_name text not null,
  expires_at integer not null,
  approved_by text references people (id),
  canvas text references canvases (id),
  collected_at integer
);
