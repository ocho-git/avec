-- What each canvas looks like from the outside, for the home page: kept by the canvas's room when it changes,
-- so the home page reads every canvas at once without waking rooms that are asleep.
create table glances (
  canvas text primary key references canvases (id),
  -- The picture for its card, as JSON (glance.ts, Cover). Null until a still exists.
  cover text,
  active_at integer,
  -- People with the canvas open now, as a JSON array of ids.
  here text not null default '[]',
  -- Lanes with an agent listening now.
  listening integer not null default 0,
  updated_at integer not null
);
