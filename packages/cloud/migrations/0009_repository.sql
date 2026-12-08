-- Which repository a canvas holds, so a second, unrelated repository is not linked onto it by accident: the hashed
-- root commit ids its first project's Mac claimed (JSON array). Set from the canvas owner's own link or Mac only.
alter table canvases add column repo text;
-- What the asking Mac claimed when it started a link: its project's repository, checked when the link is approved.
alter table links add column repo text;
