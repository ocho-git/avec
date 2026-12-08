// The thread panel (ui/ThreadView.tsx) in a real browser: its actions, the menu behind its dots, and that every notice
// keeps its words. The panel is bundled by esbuild into one page and driven by Playwright's Chromium; skipped where
// Chromium is not installed, as the daemon's browser tests are.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));

// The page: one panel per case, each in its own root, with what it proposed and the Escapes the page saw kept on window.
const ENTRY = `
import { createRoot } from 'react-dom/client';
import { apply, emptyState, parseMentions } from '@avec/protocol';
import { ThreadView, sayOnce } from './src/ui/ThreadView.tsx';
import { ListeningContext } from './src/ui/listening.ts';

window.sayOnce = sayOnce;
const state = emptyState();
let seq = 0;
const sys = { kind: 'system' };
const log = (op, actor = sys) => apply(state, { seq: ++seq, at: 1000 + seq, actor, op });
const teo = { kind: 'person', id: 'p_teo', name: 'Teo' };
const michel = { kind: 'person', id: 'p_michel', name: 'Michel' };
const claude = { kind: 'agent', agent: 'claude', laneId: 'lane_a' };
log({ type: 'lane.registered', lane: { id: 'lane_a', title: 'Coin', platform: 'web', repoRoot: '/r', branch: 'main', owner: 'p_jip', createdAt: 1, agent: 'claude' } });
const open = (id, author, text) => log({ type: 'thread.opened', thread: { id, anchor: { laneId: 'lane_a', screenId: 'Card', stateId: 'card' }, status: 'open', createdAt: 1 }, comment: { id: 'cm_' + id, threadId: id, author, text, mentions: parseMentions(text), createdAt: 1 } }, author);
open('th_note', teo, 'The card number wraps.');
open('th_done', teo, 'Freeze should be a button @claude');
log({ type: 'comment.added', comment: { id: 'cm_done_reply', threadId: 'th_done', author: claude, text: 'Freeze is a button now.', mentions: [], reply: { status: 'done', commentIds: ['cm_th_done'] }, createdAt: 2 } }, claude);
open('th_work', teo, '@claude make it red');
log({ type: 'comment.delivered', commentId: 'cm_th_work', sessionId: 'ses_a' }, claude);
open('th_held', michel, '@claude move the balance up');
open('th_wait', teo, '@claude add space');
open('th_resolved', teo, 'Say Show PIN.');
log({ type: 'thread.resolved', threadId: 'th_resolved' });

window.calls = [];
window.seenEscape = 0;
addEventListener('keydown', (e) => { if (e.key === 'Escape') window.seenEscape++; });
const base = { absent: () => false, folder: () => 'coin', request: () => null, askedFirst: () => null, macOffline: () => null, viewer: { me: 'p_jip', here: {}, online: null, names: new Map() }, people: [] };
const cases = [
  ['note', 'th_note', base],
  ['done', 'th_done', base],
  ['work', 'th_work', base],
  ['resolved', 'th_resolved', base],
  ['asking', 'th_held', { ...base, request: () => ({ kind: 'asking', agent: 'claude', commentId: 'cm_th_held', owner: 'Jip', mine: true }) }],
  ['offline', 'th_held', { ...base, request: () => ({ kind: 'offline', agent: 'claude', commentId: 'cm_th_held', owner: 'Jip' }) }],
  ['unheard', 'th_wait', { ...base, absent: () => true }],
  ['first', 'th_note', { ...base, askedFirst: () => 'Jip' }, false],
];
for (const [name, id, listening, mayChange = true] of cases) {
  const el = document.createElement('div');
  el.dataset.case = name;
  el.style.cssText = 'position:relative;width:336px;margin:8px';
  document.body.append(el);
  createRoot(el).render(
    <ListeningContext.Provider value={listening}>
      <ThreadView state={state} thread={state.threads[id]} imageBase="" now={5000} mayChange={mayChange}
        propose={(op) => { window.calls.push(op); return Promise.resolve({ ok: true, seq: 1 }); }}
        onClose={() => {}} onShowCompare={() => {}} comparing={new Set()} onCopyLink={() => {}} />
    </ListeningContext.Provider>,
  );
}
`;

type Win = { calls: { type: string; threadId?: string; released?: boolean }[]; seenEscape: number; sayOnce(s: string): string };

async function page(): Promise<{ page: Page; close(): Promise<void> }> {
  const bundle = await build({
    stdin: { contents: ENTRY, loader: 'tsx', resolveDir: join(here, '..'), sourcefile: 'entry.tsx' },
    bundle: true, write: false, format: 'iife', jsx: 'automatic', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
  });
  const browser = await chromium.launch({ headless: true });
  const p = await browser.newPage({ viewport: { width: 1200, height: 2400 } });
  await p.setContent('<!doctype html><body></body>');
  await p.addScriptTag({ content: bundle.outputFiles[0]!.text });
  await p.waitForSelector('[data-case="first"] aside');
  return { page: p, close: () => browser.close() };
}

const at = (name: string) => `[data-case="${name}"]`;
const stateLine = (p: Page, name: string) => p.$eval(`${at(name)} aside`, (a) => a.querySelector('.thread-state-text')?.textContent ?? null);
const clearCalls = (p: Page) => p.evaluate(() => { (window as unknown as Win).calls.length = 0; });
const calls = (p: Page) => p.evaluate(() => (window as unknown as Win).calls);

test('the thread panel in a browser', { skip: !existsSync(chromium.executablePath()) }, async (t) => {
  const { page: p, close } = await page();
  try {
    await t.test('the head’s actions are icons, each named, with our tooltip and its key', async () => {
      const labels = await p.$$eval(`${at('work')} .thread-head button`, (bs) => bs.map((b) => b.getAttribute('aria-label')));
      assert.deepEqual(labels, ['Resolve', 'Copy a link to this comment', 'More', 'Close']);
      assert.equal(await p.$$eval(`${at('work')} .thread-head button`, (bs) => bs.every((b) => !b.textContent?.trim())), true, 'icons only');
      assert.equal(await p.$$eval(`${at('work')} .thread-head button[title]`, (bs) => bs.length), 0, 'no title attributes');
      await p.focus(`${at('work')} .thread-resolve`);
      await p.keyboard.press('Shift+Tab');
      await p.keyboard.press('Tab');
      assert.equal(await p.textContent('[role="tooltip"]'), 'ResolveR');
      assert.equal(await p.textContent('[role="tooltip"] kbd'), 'R');
      // Someone who may not change the thread sees no resolve and no menu.
      assert.deepEqual(await p.$$eval(`${at('first')} .thread-head button`, (bs) => bs.map((b) => b.getAttribute('aria-label'))), ['Copy a link to this comment', 'Close']);
    });

    await t.test('resolve resolves; on a resolved thread the same button says Reopen, pressed, and reopens', async () => {
      await clearCalls(p);
      await p.click(`${at('note')} .thread-resolve`);
      assert.equal(await p.getAttribute(`${at('resolved')} .thread-resolve`, 'aria-label'), 'Reopen');
      assert.equal(await p.getAttribute(`${at('resolved')} .thread-resolve`, 'aria-pressed'), 'true');
      await p.click(`${at('resolved')} .thread-resolve`);
      assert.deepEqual((await calls(p)).map((c) => [c.type, c.threadId]), [['thread.resolved', 'th_note'], ['thread.reopened', 'th_resolved']]);
    });

    await t.test('Escape closes the menu first, and only the next one reaches the page (which closes the panel)', async () => {
      const seen = () => p.evaluate(() => (window as unknown as Win).seenEscape);
      const before = await seen();
      await p.click(`${at('work')} .thread-more`);
      assert.equal(await p.isVisible(`${at('work')} [role="menu"]`), true);
      assert.equal(await p.evaluate(() => document.activeElement?.getAttribute('role')), 'menuitemcheckbox', 'the first item has focus');
      await p.keyboard.press('Escape');
      assert.equal(await p.$(`${at('work')} [role="menu"]`), null, 'the menu closed');
      assert.equal(await seen(), before, 'the page did not see that Escape');
      assert.equal(await p.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'More', 'focus is back on the dots');
      await p.keyboard.press('Escape');
      assert.equal(await seen(), before + 1, 'the next Escape reaches the page');
    });

    await t.test('the agent switch keeps its words, and takes the thread back', async () => {
      await clearCalls(p);
      await p.click(`${at('work')} .thread-more`);
      const item = `${at('work')} [role="menuitemcheckbox"]`;
      assert.equal(await p.getAttribute(item, 'aria-checked'), 'true');
      assert.equal(await p.textContent(`${item} .thread-menu-text > span:first-child`), 'Claude answers replies here');
      assert.equal(await p.textContent(`${item} .thread-menu-sub`), 'Take the thread back: replies stay between people, and only a tag reaches Claude');
      await p.click(item);
      assert.equal(await p.$(`${at('work')} [role="menu"]`), null);
      assert.deepEqual(await calls(p), [{ type: 'thread.released', threadId: 'th_work', released: true }]);
    });

    await t.test('a status is said once: a line while something is under way or waits, none once a reply says how it went', async () => {
      assert.equal(await stateLine(p, 'done'), null);
      assert.equal(await stateLine(p, 'note'), null);
      assert.equal(await stateLine(p, 'resolved'), null);
      assert.equal(await stateLine(p, 'work'), 'Claude · Working on it');
      assert.equal(await p.textContent(`${at('done')} .status`), 'Done');
    });

    await t.test('notices keep their words', async () => {
      assert.equal(await stateLine(p, 'asking'), 'Waiting for Jip to allow this');
      assert.equal(await p.textContent(`${at('asking')} .ask-answer > span:first-child`), 'Michel may not prompt Claude on your Mac.');
      assert.deepEqual(await p.$$eval(`${at('asking')} .ask-buttons button`, (bs) => bs.map((b) => b.textContent)), ['Don’t allow', 'Allow']);
      assert.equal(await stateLine(p, 'offline'), 'Waiting for Jip’s Mac');
      assert.equal(await stateLine(p, 'unheard'), 'Claude · Nobody is listening');
      assert.equal(await p.textContent(`${at('unheard')} .unheard`), 'Open Claude Code in coin to pick it up.');
      await p.fill(`${at('first')} textarea`, '@claude make it bigger');
      assert.equal(await p.textContent(`${at('first')} .composer-hint`), 'Jip will be asked first.');
      // Nothing written: the line under the field takes no room.
      assert.equal(await p.$(`${at('note')} .composer-hint`), null);
    });

    await t.test('a place named twice in a row is said once', async () => {
      const once = (s: string) => p.evaluate((x) => (window as unknown as Win).sayOnce(x), s);
      assert.equal(await once('Card · Card'), 'Card');
      assert.equal(await once('Card · card · Frozen'), 'Card · Frozen');
      assert.equal(await once('Card · Frozen · Card'), 'Card · Frozen · Card');
      assert.equal(await p.textContent(`${at('note')} h2`), 'Card');
    });
  } finally {
    await close();
  }
});
