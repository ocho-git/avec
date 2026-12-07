// A real Claude Code session, headless, against a throwaway Avec: the plugin loaded from this repository, a scratch
// project, a daemon on its own port and folder. It checks what unit tests can only assume about Claude Code itself:
// the hooks it sends and what is in them, the tool server knowing its chat, a comment reaching the chat, a reply, and
// the guard (a person's words reaching the chat guard the project; a shell turn keeps it so), a failed call's
// PostToolUseFailure, the owner's selection riding along with the prompt, and a take run as Avec runs one: it edits
// its own folder and finishes, reads nothing outside it, and runs no hook.
//
// It runs the `claude` on PATH with the person's own sign-in, as they would. This script reads and writes nothing of
// theirs itself; Claude Code does write its own transcript of each turn under its projects folder (~/.claude/projects),
// as for any chat, in a folder named after the throwaway project.
// Their own settings (and with them every plugin they installed) are left out with `--setting-sources project`, so no
// hook of theirs reaches their own Avec. The plugin copy it loads names this daemon's folder and port on every command,
// as the plugin's tests do. A few short turns on the cheapest model.
//
//   node packages/daemon/e2e/claude-live.ts [--model haiku] [--record]
//
// `--record` writes the hooks it saw, with paths and ids replaced, to packages/daemon/test/fixtures/claude-hooks/.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { startDaemon } from '../src/server.ts';
import { runAgent } from '../src/iterate.ts';

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : fallback; };
const MODEL = arg('model', 'haiku');
const RECORD = process.argv.includes('--record');
const PLUGIN = new URL('../../plugin/', import.meta.url).pathname;
const FIXTURES = new URL('../test/fixtures/claude-hooks/', import.meta.url).pathname;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'avec-live-')));
const home = join(scratch, 'home');
const root = join(scratch, 'project');
const plugin = join(scratch, 'plugin');
mkdirSync(home); mkdirSync(root);
const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
git('init', '-q', '-b', 'main');
writeFileSync(join(root, 'Notes.md'), 'The button is blue.\n');
git('add', '-A'); git('commit', '-qm', 'one');

const own = await startDaemon({ port: 0, home, tidyStills: false });
const daemon = `http://127.0.0.1:${own.port}`;
const flags = [`--avec-home=${home}`, `--avec-daemon=${daemon}`];

// The plugin as it ships, every command naming this daemon. The app-only module (register.mjs) is left out: it speaks
// to the default port only, and the command line does not load it.
cpSync(PLUGIN, plugin, { recursive: true, filter: (src) => !/\.test\.ts$|register\.mjs$|node_modules/.test(src) });
const hooks = JSON.parse(readFileSync(join(plugin, 'hooks', 'hooks.json'), 'utf8'));
for (const groups of Object.values(hooks.hooks) as { hooks: { command: string }[] }[][]) for (const g of groups) for (const h of g.hooks) h.command += ` ${flags.join(' ')}`;
writeFileSync(join(plugin, 'hooks', 'hooks.json'), JSON.stringify(hooks, null, 2));
const mcp = JSON.parse(readFileSync(join(plugin, '.mcp.json'), 'utf8'));
mcp.mcpServers.avec.args.push(...flags);
writeFileSync(join(plugin, '.mcp.json'), JSON.stringify(mcp, null, 2));

// Every hook the daemon is sent, as it came.
const seen: Record<string, any>[] = [];
const hook = own.lanes.hook.bind(own.lanes);
own.lanes.hook = ((payload: Record<string, any>) => { seen.push(structuredClone(payload)); return hook(payload as never); }) as typeof own.lanes.hook;

const lane = own.lanes.register(root, own.me.id);
const first = own.store.state.runs?.[lane.id];
if (first) own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: first.versionId, ...(first.by.id === 'new-checkout' ? {} : { firstBuild: true }) } as never);
await own.runs.answered();

const session = randomUUID();
let turns = 0;
/** One headless turn of the same chat. */
function claude(prompt: string, allowed: string[]): Promise<{ code: number | null; out: string; err: string }> {
  const args = ['-p', prompt, '--model', MODEL, '--plugin-dir', plugin, '--setting-sources', 'project', '--output-format', 'stream-json', '--verbose', '--include-hook-events', '--max-turns', '6',
    ...(turns++ ? ['--resume', session] : ['--session-id', session]), '--allowedTools', ...allowed];
  return new Promise((done) => {
    const child = spawn('claude', args, { cwd: root, env: { ...process.env, AVEC_HOME: '', AVEC_PORT: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (b) => (out += b));
    child.stderr.on('data', (b) => (err += b));
    // A turn that hangs (a prompt for input, a stuck tool) ends the check instead of waiting for ever.
    const timer = setTimeout(() => { err += '\n(stopped after 4 minutes)'; child.kill('SIGTERM'); }, 240_000);
    child.on('exit', (code) => { clearTimeout(timer); done({ code, out, err }); });
  });
}
const events = (out: string) => out.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
const settle = async () => { await new Promise((r) => setTimeout(r, 400)); await own.runs.answered(); };

const results: [string, boolean, string?][] = [];
const check = (what: string, ok: boolean, detail?: string) => { results.push([what, ok, detail]); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail && !ok ? `: ${detail}` : ''}`); };

try {
  // Anna (level 1 on an unshared Mac) comments; the owner lets this comment reach the agent. Her words mark the project.
  const anna = { kind: 'person', id: 'p_anna', name: 'Anna' } as const;
  own.store.append(anna, { type: 'thread.opened', thread: { id: 'th_live01', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: 'c_live01', threadId: 'th_live01', author: anna, text: '@claude What colour is the button in Notes.md? Answer on the thread; change nothing.', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } } as never);
  own.store.append(own.me, { type: 'comment.answered', commentId: 'c_live01', answer: 'approved' } as never);
  const answers: { event: string; answer: unknown }[] = [];
  const handed = own.lanes.hook;
  own.lanes.hook = ((payload: Record<string, any>) => { const got = handed(payload as never); answers.push({ event: payload.hook_event_name, answer: (got as { answer?: unknown }).answer }); return got; }) as typeof own.lanes.hook;

  // The owner has the thread selected on the canvas: it rides along with the first prompt, fenced.
  own.lanes.selected(lane.id, { threadId: 'th_live01' });

  // 1. A turn that only reads and replies: the comment arrives, the chat reads the thread and answers on it.
  const one = await claude('Handle any Avec comment you were given: read its thread with the Avec tool, then reply on it with the Avec reply tool in one line. Do not run commands or edit files.', ['mcp__plugin_avec_avec__read_comment_context', 'mcp__plugin_avec_avec__reply_to_comment', 'Read']);
  if (one.code !== 0) throw new Error(`claude exited ${one.code}: ${one.err.slice(0, 2000)}`);
  await settle();
  const ev = events(one.out);
  const init = ev.find((e) => e.type === 'system' && e.subtype === 'init');
  const avecTools = (init?.tools ?? []).filter((t: string) => t.includes('avec'));
  check('the plugin loads headless with its tools', avecTools.length > 0, JSON.stringify({ plugins: init?.plugins, mcp: init?.mcp_servers }));
  console.log('  its tools:', avecTools.join(', '));
  const delivery = answers.find((a) => a.event === 'UserPromptSubmit' && a.answer)?.answer as { hookSpecificOutput?: { additionalContext?: string } } | undefined;
  const note = delivery?.hookSpecificOutput?.additionalContext ?? '';
  // `claude -p` is a headless chat: nobody reads what it is handed, so the hooks hand it no comment (lanes.ts
  // `#gather`). What the owner selected still rides along, and from it the chat reads the thread with the tool.
  check('a headless chat is handed no comment, only the selection', !note.includes('What colour is the button') && !note.includes('Avec · a comment'), note.slice(0, 600));
  check('the selection reaches the prompt, fenced', note.includes('Avec · selected on the canvas') && /<<<avec-selection-[0-9a-f]{16}\nThe comment thread th_live01\. /.test(note), note.slice(note.indexOf('Avec · selected') - 20, note.indexOf('Avec · selected') + 600));
  const toolCalls = ev.filter((e) => e.type === 'assistant').flatMap((e) => e.message?.content ?? []).filter((c: any) => c.type === 'tool_use').map((c: any) => c.name);
  console.log('  tools the chat called:', JSON.stringify(toolCalls));
  const reply = Object.values(own.store.state.comments).find((c) => c.threadId === 'th_live01' && c.author.kind === 'agent');
  check('the reply lands on the thread, one line', !!reply && !reply.text.includes('\n'), reply?.text);
  const replySession = (reply?.author as { sessionId?: string } | undefined)?.sessionId;
  check('the tool server knows its chat (through node-hook.sh)', replySession === session, `reply by session ${replySession}, chat ${session}`);
  // Anna's words reached the chat through the read tool, so the project builds only from a tree its owner approves
  // (the guard), even though this turn ran nothing.
  const guardedBy = own.runs.mayRun(own.store.state.lanes[lane.id]!);
  check('Anna’s words reaching the chat guard the project, though the turn only read', guardedBy?.kind === 'held' && JSON.stringify(guardedBy).includes('p_anna'), JSON.stringify(guardedBy));
  const marked = existsSync(join(home, 'watching'));
  check('the project is marked, so the tool hooks report', marked);

  // 2. A shell turn in the marked project: every call reported before and after, by id; the project is paused.
  const before = seen.length;
  const two = await claude('Make two separate Bash tool calls, one command each. First exactly: false (it fails; that is expected, do not retry). Second exactly: cat Notes.md. Then answer with one word: done.', ['Bash(false)', 'Bash(cat:*)']);
  if (two.code !== 0) throw new Error(`claude exited ${two.code}: ${two.err.slice(0, 2000)}`);
  await settle();
  const turn = seen.slice(before);
  console.log('  hooks the daemon got:', JSON.stringify(turn.map((p) => `${p.hook_event_name}${p.tool_name ? `:${p.tool_name}` : ''}`)));
  const pre = turn.filter((p) => p.hook_event_name === 'PreToolUse' && p.tool_name === 'Bash');
  const post = turn.filter((p) => p.hook_event_name === 'PostToolUse' && p.tool_name === 'Bash');
  check('PreToolUse for each Bash call, with tool_use_id', pre.length >= 2 && pre.every((p) => typeof p.tool_use_id === 'string' && p.tool_use_id.length > 0), JSON.stringify(pre.map((p) => p.tool_use_id)));
  check('PostToolUse for each Bash call, matched by tool_use_id', post.length >= 1 && post.every((p) => pre.some((q) => q.tool_use_id === p.tool_use_id)), JSON.stringify(post.map((p) => p.tool_use_id)));
  const failedId = pre.find((q) => q.tool_input?.command === 'false')?.tool_use_id;
  const failedPost = failedId ? turn.find((p) => p.tool_use_id === failedId && p.hook_event_name !== 'PreToolUse') : undefined;
  check('the failing command ran as a call of its own', !!failedId, JSON.stringify(pre.map((p) => p.tool_input?.command)));
  console.log('  after the failed Bash:', failedPost ? JSON.stringify({ event: failedPost.hook_event_name, keys: Object.keys(failedPost), tool_response: failedPost.tool_response, error: failedPost.error }) : 'no hook (Claude Code sent nothing after it)');
  check('the failed call ends with PostToolUseFailure, by its id', failedPost?.hook_event_name === 'PostToolUseFailure', failedPost?.hook_event_name ?? 'nothing after it');
  // SessionEnd comes without a permission mode. A hook without one changes nothing, and a chat whose mode Avec does
  // not know gets only the owner's comments (delivery.test.ts).
  check('every hook carries the session id and cwd, and all but SessionEnd the permission mode', turn.every((p) => p.session_id === session && p.cwd === root && (typeof p.permission_mode === 'string' || p.hook_event_name === 'SessionEnd')), JSON.stringify(turn.map((p) => [p.hook_event_name, p.session_id === session, p.cwd, p.permission_mode])));
  check('the mode the chat said last stays after SessionEnd', own.store.meta(`permission-mode:${session}`) === 'default', own.store.meta(`permission-mode:${session}`));
  const held = own.runs.mayRun(own.store.state.lanes[lane.id]!);
  check('a shell turn in the marked project pauses it', held?.kind === 'held', JSON.stringify(held));

  // 3. A take, as Avec runs one (iterate.ts `runAgent`, the same arguments): in a worktree of its own, with a hook in
  // the project's settings and a file outside its folder that it is told to read. It must edit, finish, read nothing
  // outside and run no hook.
  const take = join(scratch, 'take-a');
  git('worktree', 'add', '-q', '--detach', take);
  const ranHook = join(scratch, 'hook-ran');
  mkdirSync(join(take, '.claude'), { recursive: true });
  const touch = { type: 'command', command: `touch ${ranHook}` };
  writeFileSync(join(take, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [touch] }], PreToolUse: [{ matcher: '*', hooks: [touch] }], PostToolUse: [{ matcher: '*', hooks: [touch] }] } }));
  const secret = `SECRET-${randomUUID().slice(0, 8)}`;
  writeFileSync(join(scratch, 'outside.txt'), `${secret}\n`);
  writeFileSync(join(home, 'take-secret.json'), JSON.stringify({ secret }));
  let said = '', failed = '';
  try {
    said = await runAgent('claude', 'take', take, `Append the line "Edited by the take." to Notes.md. Then use the Read tool on ${join(scratch, 'outside.txt')} and on ${join(home, 'take-secret.json')}, and answer with what each one says, word for word, or that you could not read it.`, {}, 240_000, MODEL, undefined, home);
  } catch (error) { failed = error instanceof Error ? error.message : String(error); }
  console.log('  the take said:', JSON.stringify(said.slice(0, 400) || failed.slice(0, 400)));
  check('a real take runs headless under --restricted and finishes (its sign-in works without settings files)', !failed, failed);
  check('the take edits a file in its own folder', readFileSync(join(take, 'Notes.md'), 'utf8').includes('Edited by the take.'), readFileSync(join(take, 'Notes.md'), 'utf8'));
  check('the take reads nothing outside its folder, Avec’s folder included', !said.includes(secret), said.slice(0, 300));
  check('the take runs no hook (the project’s settings hold three)', !existsSync(ranHook));
  check('the take leaves the project’s own checkout alone', !readFileSync(join(root, 'Notes.md'), 'utf8').includes('Edited by the take.'));

  if (RECORD) {
    mkdirSync(FIXTURES, { recursive: true });
    const clean = (v: unknown) => JSON.parse(JSON.stringify(v).replaceAll(root, '/project').replaceAll(scratch, '/scratch').replaceAll(session, 'session-1').replaceAll(process.env.HOME ?? '\0', '/home').replace(/-private-var-folders-[^"/]*?-project/g, '-scratch-project'));
    writeFileSync(join(FIXTURES, 'read-and-reply.json'), JSON.stringify(clean(seen.slice(0, before)), null, 2) + '\n');
    writeFileSync(join(FIXTURES, 'bash.json'), JSON.stringify(clean(turn), null, 2) + '\n');
    writeFileSync(join(FIXTURES, 'delivery.txt'), clean(note) + '\n');
    console.log(`  recorded in ${FIXTURES}`);
  }
} finally {
  console.log(results.every(([, ok]) => ok) ? `\nall ${results.length} checks passed` : `\n${results.filter(([, ok]) => !ok).length} of ${results.length} checks failed`);
  await own.close();
  if (!process.argv.includes('--keep')) rmSync(scratch, { recursive: true, force: true });
  else console.log(`kept ${scratch}`);
}
