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
