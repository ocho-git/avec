-- How each person wants to hear about one canvas. No row means "smart": an email only for what stays unseen.
create table settings (
  person text not null references people (id),
  canvas text not null references canvases (id),
  email text not null check (email in ('smart', 'always', 'never')),
  primary key (person, canvas)
);
