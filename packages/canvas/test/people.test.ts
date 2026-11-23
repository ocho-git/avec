import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actorName, avatarUrl, cleanUsername, cropSquare, directoryOf, nameNow } from '../src/model/people.ts';
import { mentionOptions } from '../src/model/pings.ts';
import { RoomApi } from '../src/auth/api.ts';

test('the directory: members, with my own profile over mine', () => {
  const dir = directoryOf(
    [{ id: 'p_a', name: 'Anna', username: 'anna', avatar: 'p_a-1234abcd' }, { id: 'p_j', name: 'Jip (old)' }],
    { id: 'p_j', name: 'Jip', username: 'jip' },
  );
  assert.deepEqual(dir.get('p_a'), { name: 'Anna', username: 'anna', avatar: 'p_a-1234abcd' });
  assert.deepEqual(dir.get('p_j'), { name: 'Jip', username: 'jip' });
});

test('a comment shows its author’s name now, else the name it carries', () => {
  const dir = directoryOf([{ id: 'p_a', name: 'Anna Visser' }]);
  assert.equal(actorName({ kind: 'person', id: 'p_a', name: 'Anna' }, dir), 'Anna Visser');
  assert.equal(actorName({ kind: 'person', id: 'p_gone', name: 'Bo' }, dir), 'Bo');
  assert.equal(actorName({ kind: 'agent', agent: 'claude' } as never, dir), 'Claude');
  assert.equal(nameNow(dir, 'p_x', 'Someone'), 'Someone');
  assert.equal(avatarUrl('p_a-1234abcd'), '/api/avatars/p_a-1234abcd');
});

test('a username as typed', () => {
  assert.equal(cleanUsername('  @anna_v '), 'anna_v');
  assert.equal(cleanUsername(''), '');
});

test('the square kept of a picture', () => {
  assert.deepEqual(cropSquare(1200, 800, 1, 0, 0), { sx: 200, sy: 0, side: 800 }, 'centred, as large as fits');
  assert.deepEqual(cropSquare(1200, 800, 1, -1, 0), { sx: 0, sy: 0, side: 800 });
  assert.deepEqual(cropSquare(1200, 800, 2, 1, 1), { sx: 800, sy: 400, side: 400 }, 'closer, at the bottom right');
  assert.deepEqual(cropSquare(600, 900, 1, 0, 5), { sx: 0, sy: 300, side: 600 }, 'kept inside');
});

test('the @ list offers a username where someone has one, found by it or by their name', () => {
  const people = [
    { id: 'p_a', name: 'Anna Visser', username: 'av' },
    { id: 'p_b', name: 'Bo de Wit' },
    { id: 'p_me', name: 'Jip', username: 'jip' },
  ];
  assert.deepEqual(mentionOptions('a', people, 'p_me').map((o) => [o.handle, o.label, o.id]), [['av', 'Anna Visser', 'p_a']]);
  assert.deepEqual(mentionOptions('av', people, 'p_me').map((o) => o.handle), ['av']);
  assert.deepEqual(mentionOptions('bo', people, 'p_me').map((o) => o.handle), ['bo']);
  assert.deepEqual(mentionOptions('j', people, 'p_me').map((o) => o.handle), [], 'not me');
  assert.equal(mentionOptions('c', people, 'p_me')[0]?.agent, true);
});

test('the profile calls: a change as JSON, a picture as its own bytes, the room’s sentence when refused', async () => {
  const seen: { method?: string; path: string; type?: string | null; body?: unknown }[] = [];
  const api = new RoomApi(async (path, init) => {
    seen.push({ method: init?.method, path, type: new Headers(init?.headers).get('content-type'), body: init?.body });
    if (path === '/api/me' && init?.method === 'POST') return Response.json({ error: 'That username is taken.' }, { status: 400 });
    return Response.json({ profile: { id: 'p_j', name: 'Jip', avatar: 'p_j-0000aaaa' } });
  });
  const refused = await api.setProfile({ username: 'anna' });
  assert.deepEqual(refused, { ok: false, status: 400, reason: 'That username is taken.', said: true });
  const picture = new Blob([new Uint8Array([0x52, 0x49])], { type: 'image/webp' });
  const put = await api.setAvatar(picture);
  assert.equal(put.ok && put.value.profile.avatar, 'p_j-0000aaaa');
  await api.removeAvatar();
  assert.deepEqual(seen.map((s) => [s.method, s.path, s.type]), [['POST', '/api/me', 'application/json'], ['PUT', '/api/me/avatar', 'image/webp'], ['DELETE', '/api/me/avatar', null]]);
  assert.equal(seen[1]!.body, picture);
});
