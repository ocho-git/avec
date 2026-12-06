// Deterministic app-server stand-in used by lifecycle tests and the isolated browser playground.
import { randomUUID } from 'node:crypto';
import type { CodexConnect } from '../src/conversations.ts';
import type { Rpc } from '../src/codex/rpc.ts';
export function fakeCodex(options: { delay?: number; onCall?: (method: string, params: any) => void; failStarts?: number } = {}): CodexConnect {
  return async (_cwd, handlers) => {
    let threadId = '', turnId = '', pending = '', text = '', closed = false;
    const timers = new Set<NodeJS.Timeout>();
    const later = (fn: () => void, ms: number) => { const timer = setTimeout(() => { timers.delete(timer); if (!closed) fn(); }, ms); timers.add(timer); };
    const event = (method: string, params: object) => handlers.event({ method, params: { threadId, ...params } });
    const complete = (status = 'completed') => event('turn/completed', { turn: { id: turnId, status } });
    const reply = (message: string) => {
      const itemId = randomUUID();
      event('item/agentMessage/delta', { itemId, delta: message.slice(0, 15) });
      later(() => event('item/agentMessage/delta', { itemId, delta: message.slice(15) }), options.delay ?? 100);
      later(() => { event('item/completed', { item: { type: 'agentMessage', id: itemId, text: message } }); complete(); }, (options.delay ?? 100) * 2);
    };
    const rpc: Rpc = {
      async request(method, params: any) {
        options.onCall?.(method, params);
        switch (method) {
          case 'account/read': return { account: { type: 'chatgpt' } } as any;
          case 'model/list': return { data: [{ model: 'test-codex', displayName: 'Test Codex', hidden: false }] } as any;
          case 'thread/start': case 'thread/resume': threadId = params.threadId ?? randomUUID(); return { thread: { id: threadId }, model: 'test-codex' } as any;
          case 'turn/start':
            if (options.failStarts && options.failStarts-- > 0) throw new Error('Codex refused the turn.');
            turnId = randomUUID(); text = params.input[0].text;
            event('turn/started', { turn: { id: turnId } });
            later(() => {
              if (text.includes('test mcp approval')) {
                pending = 'approval';
                handlers.request({ id: 'ask-mcp', method: 'mcpServer/elicitation/request', params: { threadId, turnId, serverName: 'avec', mode: 'form', _meta: { codex_approval_kind: 'mcp_tool_call', tool_description: 'Read the comment context' }, message: 'Allow Avec to read this comment?', requestedSchema: { type: 'object', properties: {} } } });
              } else if (text.includes('test approval')) {
                pending = 'approval';
                handlers.request({ id: 'ask-1', method: 'item/commandExecution/requestApproval', params: { threadId, turnId, itemId: 'tool-1', command: 'echo "Avec approval test"', reason: 'Test only; no command will run.' } } as any);
              } else if (text.includes('test question')) {
                pending = 'question';
                handlers.request({ id: 'ask-2', method: 'item/tool/requestUserInput', params: { threadId, turnId, itemId: 'q-1', questions: [{ id: 'color', header: 'Accent', question: 'Which accent should the sample use?', isOther: true, isSecret: false, options: [{ label: 'Blue', description: 'Cool and calm' }, { label: 'Orange', description: 'Warm and bright' }] }] } } as any);
              } else if (!text.includes('test wait')) reply('Test Codex: your message arrived, and this response streamed into the panel.');
            }, options.delay ?? 100);
            return { turn: { id: turnId } } as any;
          case 'turn/interrupt': for (const t of timers) clearTimeout(t); timers.clear(); complete('interrupted'); return {} as any;
          case 'turn/steer': reply('Test Codex: received your steering message.'); return {} as any;
          default: return {} as any;
        }
      },
      respond(_id, result: any) { reply(pending === 'approval' ? `Test approval: ${result.decision ?? result.action}. No command ran.` : `Test answer: ${result.answers.color.answers.join(', ')}.`); },
      reject() {},
      async close() { closed = true; for (const t of timers) clearTimeout(t); timers.clear(); handlers.exit(new Error('Test runtime closed.')); },
    };
    return rpc;
  };
}
