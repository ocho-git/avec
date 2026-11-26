import type { Lane } from '@avec/protocol';
import type { Lanes } from './lanes.ts';
import { readMap } from './capture/flows.ts';

export function readiness(lanes: Lanes, cwd: string, webStatus?: (lane: Lane) => { running: boolean; note?: string; discovery?: {checks:{title:string;ok:boolean;message?:string}[]} }) {
  const lane = lanes.laneAt(cwd);
  if (!lane) return { ready: false, checks: [{ name: 'Project', ok: false, detail: 'Run avec setup in your app’s Git checkout.' }] };
  const store = lanes.store, state = store.state;
  const map = readMap(lane.repoRoot);
  const frameIds = Object.values(state.current[lane.id] ?? {});
  const providers = (['claude', 'codex'] as const).map((agent) => {
    const linked = !!store.meta(agent === 'codex' ? `codex-desktop:${lane.id}` : `native:${lane.id}:claude`);
    const work = lanes.work.get(lane.id, agent);
    const replies = Object.values(state.comments).filter((c) => c.author.kind === 'agent' && c.author.agent === agent && state.threads[c.threadId]?.anchor.laneId === lane.id && c.reply?.readReceipt && c.reply.commentIds?.some((id) => work?.commentIds.includes(id)));
    const hook = Object.values(state.turns).filter((t) => t.laneId === lane.id && (t.agent ?? 'claude') === agent).at(-1);
    return { agent, linked, delivery: work && lanes.work.finished(work, agent) ? 'replied' : work?.phase ?? 'not tested', replyVerified: replies.length > 0, hookSeen: !!hook, ...(hook ? { hookAt: hook.endedAt ?? hook.startedAt } : {}) };
  });
  const capture = state.captures?.[lane.id];
  const web = map && !('problems' in map) && map.map.app.web ? webStatus?.(lane) : undefined;
  const webTotal = map && !('problems' in map) ? map.map.screens.reduce((n,s) => n+s.states.filter(t=>t.web).length,0) : 0;
  const webCurrent = new Set(Object.values(state.frames).filter(f=>f.laneId===lane.id && f.source==='web' && f.versionId===state.laneVersions[lane.id]?.at(-1)).map(f=>JSON.stringify(f.subject))).size;
  const checks = [
    { name: 'Project', ok: true, detail: lane.title },
    { name: 'Chat', ok: providers.some((p) => p.linked), detail: providers.filter((p) => p.linked).map((p) => p.agent).join(', ') || 'Run avec connect codex inside your Codex chat, or /avec-connect in Claude.' },
    { name: 'Screen map', ok: !!map && !('problems' in map), detail: !map ? 'Ask your agent to prepare the project’s native previews or web routes in .avec/map.json.' : 'problems' in map ? map.problems.join('; ') : `${map.map.screens.length} screens` },
    ...(web ? [{ name: 'Live web pages', ok: web.running && !web.note, detail: web.note ?? (web.running ? 'Interactive pages connected. History snapshots are captured separately.' : 'Run avec web start.') }] : []),
    ...(web ? [{name:'Application data',ok:!!web.discovery?.checks.length && web.discovery.checks.every(c=>c.ok),detail:web.discovery?.checks.length ? web.discovery.checks.map(c=>`${c.title}: ${c.ok ? 'ready' : c.message ?? 'unavailable'}`).join('; ') : 'Not checked. Ask your agent to configure read-only checks in .avec/pages.json.'}] : []),
    { name: 'Screens', ok: frameIds.length > 0 && capture?.phase === 'ready' && capture.versionId === state.laneVersions[lane.id]?.at(-1), detail: capture?.phase === 'failed' ? capture.note ?? 'Refresh failed; older screens remain visible.' : webTotal ? `${webCurrent} of ${webTotal} web states captured for this version; others on demand${capture?.phase === 'updating' ? `; ${capture.note ?? 'updating'}` : ''}` : `${frameIds.length} screens captured${capture?.phase === 'updating' ? '; updating' : capture?.phase !== 'ready' ? '; refresh not yet verified' : ''}` },
    { name: 'Comment round trip', ok: providers.some((p) => p.linked && p.replyVerified), detail: 'Verified only after a linked agent reads a test comment and replies with its receipt.' },
  ];
  return { laneId: lane.id, ready: checks.every((c) => c.ok), checks, providers, capture };
}
