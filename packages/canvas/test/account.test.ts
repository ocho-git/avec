import assert from 'node:assert/strict';
import { test } from 'node:test';
import { probeRoom, RoomApi } from '../src/auth/api.ts';
import { isEmailSignInLink, isLocalHost, routeOf, withoutSignInParams } from '../src/route.ts';

test('which page an address is', () => {
  assert.deepEqual(routeOf({ pathname: '/', search: '' }), { page: 'home', list: false });
  assert.deepEqual(routeOf({ pathname: '/', search: '?list' }), { page: 'home', list: true });
  assert.deepEqual(routeOf({ pathname: '/c/t3dn2ru4m7/lane/x', search: '' }), { page: 'canvas', canvasId: 't3dn2ru4m7' });
  assert.deepEqual(routeOf({ pathname: '/join/DmnXdUfkbNLtXj8EDmKXNlkvTAkM6Lq0pxYuyRfB_QY', search: '' }), { page: 'join', code: 'DmnXdUfkbNLtXj8EDmKXNlkvTAkM6Lq0pxYuyRfB_QY' });
  assert.deepEqual(routeOf({ pathname: '/link', search: '?code=AB12-cd34' }), { page: 'link', code: 'ab12-cd34' });
  assert.deepEqual(routeOf({ pathname: '/join/x', search: '' }), { page: 'home', list: false }, 'too short to be an invite');
});

test('a sign-in link by email is recognised, and its parts taken off afterwards', () => {
  assert.equal(isEmailSignInLink('?mode=signIn&oobCode=abc&apiKey=k'), true);
  assert.equal(isEmailSignInLink('?code=abcd-efgh'), false);
  assert.equal(withoutSignInParams({ pathname: '/link', search: '?code=abcd-efgh&mode=signIn&oobCode=x&apiKey=k&lang=en', hash: '#a' }), '/link?code=abcd-efgh#a');
  assert.equal(withoutSignInParams({ pathname: '/join/c0de', search: '?mode=signIn&oobCode=x', hash: '' }), '/join/c0de');
  assert.equal(isLocalHost('127.0.0.1'), true);
  assert.equal(isLocalHost('avec.dev'), false);
});

/** A stand-in for the room: records requests, answers from a table. */
function room(answers: Record<string, [number, unknown] | [number, string, string]>) {
  const asked: { method: string; path: string; body?: unknown; credentials?: string }[] = [];
  const api = new RoomApi(async (path, init) => {
    const method = init?.method ?? 'GET';
    asked.push({ method, path, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}), ...(init?.credentials ? { credentials: init.credentials } : {}) });
    const [status, body, type = 'application/json'] = answers[`${method} ${path}`] ?? [404, { error: 'Not found.' }];
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });
  });
  return { api, asked };
}

test('the API client: same-origin requests with our cookie, answers in plain words', async () => {
  const { api, asked } = room({
    'POST /api/session': [200, { person: { kind: 'person', id: 'p1', name: 'Anna' }, inviteProblem: 'This invite is for bea@example.com.' }],
    'POST /api/c/c1/invites': [400, { error: 'That is not an email address.' }],
    'GET /api/link/abcd-efgh': [200, { hostName: "Jip's MacBook" }],
  });
  const signed = await api.session('token', 'code');
  assert.ok(signed.ok && signed.value.inviteProblem === 'This invite is for bea@example.com.');
  assert.deepEqual(asked[0], { method: 'POST', path: '/api/session', body: { idToken: 'token', invite: 'code' }, credentials: 'same-origin' });
  const refused = await api.invite('c1', 'nope');
  assert.deepEqual(refused, { ok: false, status: 400, reason: 'That is not an email address.', said: true });
  const link = await api.linkInfo('abcd-efgh');
  assert.ok(link.ok && link.value.hostName === "Jip's MacBook");
  await api.approveLink('abcd-efgh', 'c1');
  assert.deepEqual(asked.at(-1)?.body, { user: 'abcd-efgh', canvas: 'c1' });
});

test('the room answers /api/me itself; the daemon on this Mac answers with the page', async () => {
  assert.deepEqual(await probeRoom(room({ 'GET /api/me': [401, { error: 'Not signed in.' }] }).api), { room: true, me: null });
  const me = { person: { kind: 'person', id: 'p1', name: 'Jip' }, canvases: [], hosts: [] };
  assert.deepEqual(await probeRoom(room({ 'GET /api/me': [200, me] }).api), { room: true, me });
  assert.deepEqual(await probeRoom(room({ 'GET /api/me': [200, '<!doctype html>', 'text/html'] }).api), { room: false });
  assert.deepEqual(await probeRoom(new RoomApi(async () => { throw new Error('offline'); })), { room: false });
});
