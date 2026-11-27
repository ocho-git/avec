-- Sessions that can be ended, and links that say how old they are.

-- Bumped by "sign out everywhere": every session cookie carries the version it was made at, and one made
-- before the bump stops working. Everyone starts at 0, which is also what a cookie from before this means.
alter table people add column session_version integer not null default 0;

-- When a Mac asked to be linked, so the page can say how long ago. Null for links made before this.
alter table links add column created_at integer;
