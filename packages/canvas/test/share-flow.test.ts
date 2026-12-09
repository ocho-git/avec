import assert from 'node:assert/strict';
import { test } from 'node:test';
import { destination, suggestedProject, withProject } from '../src/ui/account/share-flow.ts';

test('the project name travels to avec.dev as plain text, as a suggestion', () => {
  const url = withProject('https://avec.dev/link/ab12-cd34', 'Zwaailicht');
  assert.equal(url, 'https://avec.dev/link/ab12-cd34?project=Zwaailicht');
  assert.equal(suggestedProject(new URL(url).search), 'Zwaailicht');
  assert.equal(suggestedProject('?project=' + encodeURIComponent('A‮B\nC ' + 'x'.repeat(100))).length, 80);
  assert.equal(suggestedProject('?project=' + encodeURIComponent('A‮B\nC')), 'A B C');
  assert.equal(withProject('https://avec.dev/link/x', '  '), 'https://avec.dev/link/x');
});

test('one click where it can: a new project with nothing to choose, or the one already named after it', () => {
  assert.deepEqual(destination([], 'Zwaailicht'), { pick: 'new', name: 'Zwaailicht', choose: false });
  assert.deepEqual(destination([{ id: 'c1', name: 'zwaailicht', role: 'owner' }], 'Zwaailicht'), { pick: 'c1', name: 'Zwaailicht', choose: false });
  const several = destination([{ id: 'c1', name: 'Other', role: 'owner' }, { id: 'c2', name: 'Third', role: 'member' }], 'Zwaailicht');
  assert.equal(several.choose, true);
  assert.equal(several.pick, 'new');
  assert.equal(several.name, 'Zwaailicht');
});

test('one click only for a link just started from this Mac’s own canvas; anything else gets the full page', async () => {
  const { quickApproval } = await import('../src/ui/account/share-flow.ts');
  const now = 1_000_000;
  const fresh = { referrer: 'http://127.0.0.1:4747/', search: '?project=Zwaailicht', createdAt: now - 30_000, now };
  assert.equal(quickApproval(fresh), true);
  assert.equal(quickApproval({ ...fresh, createdAt: now - 121_000 }), false, 'more than two minutes old');
  assert.equal(quickApproval({ ...fresh, referrer: 'https://mail.example/' }), false, 'opened from somewhere else');
  assert.equal(quickApproval({ ...fresh, referrer: '' }), false, 'opened with no page before it');
  assert.equal(quickApproval({ ...fresh, search: '' }), false, 'without the project');
  assert.equal(quickApproval({ ...fresh, createdAt: undefined }), false, 'age unknown');
});

test('a project whose committed file names a canvas: that one, when the person is on it; otherwise the choice, and why', async () => {
  const { suggestedCanvas } = await import('../src/ui/account/share-flow.ts');
  assert.equal(suggestedCanvas('?code=abcd-efgh&canvas=c_kitchen1'), 'c_kitchen1');
  assert.equal(suggestedCanvas('?canvas=' + encodeURIComponent('../x')), undefined, 'an id or nothing');
  const on = [{ id: 'c_mine', name: 'Other', role: 'owner' }, { id: 'c_kitchen1', name: 'Kitchen', role: 'member' }];
  assert.deepEqual(destination(on, 'Kitchen', 'c_kitchen1'), { pick: 'c_kitchen1', name: 'Kitchen', choose: true }, 'preselected, never one click while another canvas is there');
  assert.deepEqual(destination([on[1]!], 'Kitchen', 'c_kitchen1'), { pick: 'c_kitchen1', name: 'Kitchen', choose: false }, 'the only canvas: nothing to choose');
  const off = destination([{ id: 'c_mine', name: 'Other', role: 'owner' }], 'Kitchen', 'c_kitchen1');
  assert.equal(off.choose, true);
  assert.equal(off.notOn, true);
  assert.equal(off.pick, 'new', 'never another project’s canvas by default');
});

test('an existing canvas is never the default for a project it may not belong to; one of another repository is never picked', () => {
  const mine = [{ id: 'c_app', name: 'Zwaailicht', role: 'owner' }, { id: 'c_other', name: 'Sudoku', role: 'owner' }];
  // The project's name matches no canvas: a new canvas, not the first one of yours (how a second repository got linked).
  assert.equal(destination(mine, 'Kitchen').pick, 'new');
  // The room says which canvas holds this repository: that one, whatever the name.
  assert.equal(destination(mine, 'Kitchen', undefined, { c_app: 'other', c_other: 'same' }).pick, 'c_other');
  // Named like a canvas of another repository: not that one.
  assert.equal(destination(mine, 'Zwaailicht', undefined, { c_app: 'other', c_other: 'open' }).pick, 'new');
  // The committed file names a canvas of another repository: not that one either, and not said as "not on it".
  const wanted = destination(mine, 'Kitchen', 'c_app', { c_app: 'other', c_other: 'open' });
  assert.equal(wanted.pick, 'new');
  assert.equal(wanted.notOn, undefined);
  // To a canvas of its own: new, whatever else fits.
  assert.equal(destination(mine, 'Zwaailicht', undefined, { c_app: 'same', c_other: 'open' }, true).pick, 'new');
});

test('a Mac whose repository a canvas already holds gets that canvas preselected, one it is a member of too', () => {
  const canvases = [{ id: 'mine', name: 'Scratch', role: 'owner' }, { id: 'team', name: 'AutoIQ', role: 'member' }];
  const chosen = destination(canvases, 'AutoIQ-wt', undefined, { mine: 'open', team: 'same' });
  assert.equal(chosen.pick, 'team', 'not “A new project”');
  // A canvas that holds another repository still cannot be picked, and a project sent to its own canvas still goes new.
  assert.equal(destination(canvases, 'AutoIQ', undefined, { mine: 'other', team: 'other' }).pick, 'new');
  assert.equal(destination(canvases, 'AutoIQ', undefined, { mine: 'open', team: 'same' }, true).pick, 'new');
});
