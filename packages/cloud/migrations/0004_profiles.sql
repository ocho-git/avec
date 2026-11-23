-- How a person shows up to others: the name they chose, a username to be tagged by, and a picture.
alter table people add column username text;
alter table people add column avatar text;
create unique index people_by_username on people (username) where username is not null;
