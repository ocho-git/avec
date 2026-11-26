import assert from 'node:assert/strict';
import { test } from 'node:test';
import { socialPreview, withSocialHead } from '../src/social.ts';

test('project and invite previews differ, escape names and do not expose credentials in image URLs', async () => {
  const dir = { previewName: async () => 'Sudoku <script>" & friends', invitePreviewName: async () => 'Sudoku' };
  const project = await socialPreview(new URL('https://avec.dev/c/abc123?token=do-not-copy#thread=x'), dir);
  const invite = await socialPreview(new URL('https://avec.dev/join/secret-invitation-code'), dir);
  assert.equal(project!.url, 'https://avec.dev/c/abc123');
  assert.equal(invite!.title, 'Join Sudoku on Avec');
  assert.notEqual(project!.image, invite!.image);
  assert.ok(!invite!.image.includes('secret-invitation-code'));
  const html = withSocialHead('<html><head><title>Avec</title><!-- social:start --><meta name="description" content="old"/><!-- social:end --></head><body>app</body></html>', project!);
  assert.ok(html.includes('Sudoku &lt;script&gt;&quot; &amp; friends'));
  assert.ok(html.includes('summary_large_image'));
  assert.ok(html.includes('noindex, nofollow'));
  assert.ok(!html.includes('content="old"'));
  assert.ok(!html.includes('do-not-copy'));
  assert.ok(html.includes('<body>app</body>'));
  assert.equal(await socialPreview(new URL('https://avec.dev/c/abc123/images/private'), dir), undefined);
});

test('unknown or expired invitations get a generic invitation card', async () => {
  const dir = { previewName: async () => undefined, invitePreviewName: async () => undefined };
  assert.equal((await socialPreview(new URL('https://avec.dev/join/expired123'), dir))!.title, 'You’re invited to Avec');
});
