import test from 'node:test';
import assert from 'node:assert/strict';
import { CodexRpc } from '../src/codex/rpc.ts';

test('JSONL transport handles split output and bidirectional requests, then cleans up', async () => {
  const script = `
    const rl=require('node:readline').createInterface({input:process.stdin});
    rl.on('line',line=>{const m=JSON.parse(line);
      if(m.method==='initialize') process.stdout.write(JSON.stringify({id:m.id,result:{}})+'\\n');
      if(m.method==='echo') { const s=JSON.stringify({id:m.id,result:m.params})+'\\n'; process.stdout.write(s.slice(0,5)); setTimeout(()=>process.stdout.write(s.slice(5)),5); }
      if(m.method==='ask') process.stdout.write(JSON.stringify({id:'server-id',method:'item/tool/requestUserInput',params:{threadId:'test',questions:[]}})+'\\n');
      if(m.id==='server-id'&&m.result) process.stdout.write(JSON.stringify({method:'answered',params:m.result})+'\\n');
    });`;
  let answered = false;
  const rpc = new CodexRpc(process.cwd(), {
    event(e) { if (e.method === 'answered') answered = true; },
    request(r) { rpc.respond(r.id, { answers: {} }); }, exit() {},
  }, {}, [process.execPath, '-e', script]);
  try {
    await rpc.initialize();
    assert.deepEqual(await rpc.request('echo', { hello: 'world' }), { hello: 'world' });
    const pending = rpc.request('ask').catch(() => undefined);
    for (let i = 0; i < 100 && !answered; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(answered, true);
    await rpc.close(); await pending;
    await assert.rejects(rpc.request('echo'), /disconnected/);
  } finally { await rpc.close(); }
});
test('malformed server events reject pending operations and close the process', async () => {
  const rpc = new CodexRpc(process.cwd(), { event() {}, request() {}, exit() {} }, {}, [process.execPath, '-e', `process.stdin.on('data',()=>process.stdout.write('not JSON\\n'))`]);
  try { await assert.rejects(rpc.request('initialize'), /Could not read a Codex event/); } finally { await rpc.close(); }
});
