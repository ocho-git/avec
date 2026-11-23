-- One meeting per canvas for its huddle: voice, faces and screen share. Made the first time someone joins.
alter table canvases add column meeting text;
