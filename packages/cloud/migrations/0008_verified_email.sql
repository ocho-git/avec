-- The email a person signed in with, only when Firebase says it was checked. A Mac shows it beside its owner's name,
-- which anyone can choose freely, so two people called the same cannot be mixed up. Filled at their next sign-in.
alter table people add column verified_email text;
