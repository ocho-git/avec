-- Sharing a canvas: a link anyone may use to join (until its owner makes a new one), and people taken off a
-- canvas, who stay out until its owner invites them again by email.

-- The canvas's join link. Shown to its owner whenever they look, so it is kept as it is, not as a hash.
alter table canvases add column join_code text;
create unique index canvases_by_join_code on canvases (join_code);

create table removed (
  canvas text not null references canvases (id),
  -- Both, so signing in another way does not get someone back in: the person, and the address they had.
  person text references people (id),
  email text,
  removed_by text not null references people (id),
  removed_at integer not null
);
create index removed_by_canvas on removed (canvas);
