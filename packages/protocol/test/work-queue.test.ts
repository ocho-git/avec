import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WorkQueue } from '../src/work-queue.ts';

test('bounded queue prioritizes visible work, drops aborted pending work and continues after failure', async () => {
  const queue = new WorkQueue(1), order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(r=>{release=r;});
  const first = queue.run(async()=>{order.push('first');await gate;});
  await Promise.resolve();
  const background = queue.run(async()=>{order.push('background');},20);
  const abort = new AbortController();
  const obsolete = queue.run(async()=>{order.push('obsolete');},0,abort.signal);
  const rejected = assert.rejects(obsolete);
  abort.abort();
  const focused = queue.run(async()=>{order.push('focused');throw Error('failed');},1);
  const failure = assert.rejects(focused,/failed/);
  release();await Promise.all([first,background,rejected,failure]);
  assert.deepEqual(order,['first','focused','background']);
});
