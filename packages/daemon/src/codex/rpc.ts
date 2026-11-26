// One owned app-server per conversation. JSONL is bidirectional: requests from Codex are never implicitly approved.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { ServerRequest } from './generated/ServerRequest.ts';

export const CODEX_VERSION = '0.169.1';
const require = createRequire(import.meta.url);
export const codexCLI = (): string => join(dirname(require.resolve('@openai/codex/package.json')), 'bin/codex.js');
export interface RpcEvent { method: string; params: Record<string, any> }
export interface Rpc {
  request<T = any>(method: string, params?: unknown): Promise<T>;
  respond(id: number | string, result: unknown): void;
  reject(id: number | string, message: string): void;
  close(): Promise<void>;
}
export interface RpcHandlers {
  event(event: RpcEvent): void;
  request(request: ServerRequest): void;
  exit(error: Error): void;
}

export class CodexRpc implements Rpc {
  #child: ChildProcessWithoutNullStreams;
  #next = 0;
  #pending = new Map<number, { resolve(v: any): void; reject(e: Error): void; timer: NodeJS.Timeout }>();
  #ended = false;
  #done: Promise<void>;
  constructor(cwd: string, handlers: RpcHandlers, env: NodeJS.ProcessEnv = {}, command = [process.execPath, codexCLI(), 'app-server', '--listen', 'stdio://']) {
    this.#child = spawn(command[0]!, command.slice(1), { cwd, env: { ...process.env, ...env }, stdio: 'pipe' });
    // Raw stderr can contain commands and paths. It is intentionally never forwarded to the canvas.
    this.#child.stderr.resume();
    let buffer = '';
    this.#child.stdout.setEncoding('utf8');
    this.#child.stdout.on('data', (data: string) => {
      buffer += data;
      if (buffer.length > 16_000_000) return this.#fail(new Error('Codex sent an oversized message.'), handlers);
      for (;;) {
        const end = buffer.indexOf('\n');
        if (end < 0) break;
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        if (!line.trim()) continue;
        try {
          const m = JSON.parse(line);
          if (!m || typeof m !== 'object') throw new Error('Invalid message');
          if (typeof m.method === 'string') {
            if (m.id !== undefined) handlers.request(m as ServerRequest);
            else handlers.event({ method: m.method, params: m.params ?? {} });
          } else if (typeof m.id === 'number') {
            const pending = this.#pending.get(m.id);
            if (!pending) continue;
            clearTimeout(pending.timer); this.#pending.delete(m.id);
            if (m.error) pending.reject(new Error(String(m.error.message ?? 'Codex request failed.')));
            else pending.resolve(m.result);
          }
        } catch (error) { this.#fail(new Error(`Could not read a Codex event: ${error instanceof Error ? error.message : error}`), handlers); }
      }
    });
    this.#done = new Promise((resolve) => this.#child.once('close', () => { this.#fail(new Error('Codex disconnected. Send another message to reconnect.'), handlers); resolve(); }));
    this.#child.on('error', (e) => this.#fail(e, handlers));
    this.#child.stdin.on('error', (e) => this.#fail(e, handlers));
  }
  #fail(error: Error, handlers: RpcHandlers): void {
    if (this.#ended) return;
    this.#ended = true;
    for (const p of this.#pending.values()) { clearTimeout(p.timer); p.reject(error); }
    this.#pending.clear();
    this.#child.kill();
    handlers.exit(error);
  }
  #write(message: unknown): void {
    if (this.#ended) throw new Error('Codex is disconnected.');
    this.#child.stdin.write(JSON.stringify(message) + '\n');
  }
  request<T = any>(method: string, params: unknown = {}): Promise<T> {
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error(`Codex did not answer ${method}.`)); }, 60_000);
      timer.unref();
      this.#pending.set(id, { resolve, reject, timer });
      try { this.#write({ id, method, params }); }
      catch (e) { clearTimeout(timer); this.#pending.delete(id); reject(e); }
    });
  }
  notify(method: string, params?: unknown): void { this.#write({ method, ...(params ? { params } : {}) }); }
  respond(id: number | string, result: unknown): void { this.#write({ id, result }); }
  reject(id: number | string, message: string): void { this.#write({ id, error: { code: -32601, message } }); }
  async close(): Promise<void> {
    this.#child.stdin.end();
    this.#child.kill('SIGTERM');
    const kill = setTimeout(() => this.#child.kill('SIGKILL'), 2000); kill.unref();
    await this.#done; clearTimeout(kill);
  }
  async initialize(): Promise<void> {
    await this.request('initialize', { clientInfo: { name: 'avec', title: 'Avec', version: '0.1.0' }, capabilities: { experimentalApi: false } });
    this.notify('initialized');
  }
}
