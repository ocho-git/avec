// Queue into a desktop-owned chat without starting/resuming a competing writer.
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { promisify } from 'node:util';
import { CodexRpc } from './rpc.ts';
import { codexReady } from './fetch.ts';

export const desktopLinkKey = (laneId: string): string => `codex-desktop:${laneId}`;
export const isThreadId = (id: string): boolean => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
export interface DesktopLink { threadId: string; title: string }
export interface DesktopTransport {
  inspect(cwd: string, threadId: string): Promise<DesktopLink>;
  queue(cwd: string, threadId: string, text: string): Promise<string>;
}
const exec = promisify(execFile);
export const desktopTransport: DesktopTransport = {
  async inspect(cwd, threadId) {
    if (!isThreadId(threadId)) throw new Error('Paste a Codex chat ID or its codex://threads/ link.');
    threadId = threadId.toLowerCase();
    await codexReady();
    const rpc = new CodexRpc(cwd, { event() {}, request(r) { rpc.reject(r.id, 'Only reading chat metadata.'); }, exit() {} });
    try {
      await rpc.initialize();
      const { thread } = await rpc.request('thread/read', { threadId, includeTurns: false });
      if (realpathSync(thread.cwd) !== realpathSync(cwd)) throw new Error('That Codex chat belongs to a different checkout. Open a chat in this lane’s project.');
      return { threadId, title: String(thread.name || 'Codex chat').slice(0, 200) };
    } finally { await rpc.close(); }
  },
  async queue(cwd, threadId, text) {
    // --resume targets the CLI daemon, not the desktop app. The app consumes its
    // own persisted inbox. Queue only: never create a second owner of the thread.
    const { stdout } = await exec(process.execPath, [await codexReady(), 'queue', '--thread', threadId, '--message', text], { cwd, timeout: 30_000, maxBuffer: 64_000 });
    const match = /Queued message ([0-9a-f-]+) for thread ([0-9a-f-]+)\./i.exec(stdout);
    if (!match || match[2] !== threadId) throw new Error('Codex did not confirm delivery. Check the linked chat before retrying.');
    return match[1]!;
  },
};
