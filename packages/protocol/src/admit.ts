// Checks what a canvas proposes. Whoever holds the log runs this: the local daemon in private mode, the room when
// shared. One rule in both places, so a comment is admitted the same way wherever it arrives.
import { mayPropose, type Op } from './ops.ts';
import type { Actor, Anchor } from './records.ts';
import type { CanvasState } from './state.ts';
import { isMyHost, judgedAs, levelOn, mayChangeThread, mayRemoveMark, ownsLane, type Here } from './permissions.ts';
import { deviceIdFor, deviceKeyOf, deviceSigOf } from './signing.ts';
import { idHeld, laneOfTake, runDeclined, runOpen } from './state.ts';
import { parseMentions } from './text.ts';
import { askedAnchor, mayAskInstead } from './together.ts';

/**
 * Checks an op proposed by a canvas and rebuilds it from the parts a person may set.
 * The author, the time and the tags are ours to decide, never the sender's. Returns the op to append, or why not.
 * `canvasOwner`: the one proposing owns the canvas (the room knows from its members list).
 */
export function admit(proposed: Op, state: CanvasState, me: Actor, hasImage: (hash: string) => boolean = () => false, now: number = Date.now(), here: Here = {}, canvasOwner = false): Op | string {
  if (!mayPropose(proposed)) return 'A canvas cannot send this.';
  // Who is judged: the person, or for the canvas beside a Claude chat, that pane, as its stored words are judged, on
  // the Mac's own page and in the room alike (permissions.ts: judgedAs).
  const judged = judgedAs(me) ?? '';
  const idOk = (id: unknown): id is string => typeof id === 'string' && /^[a-z]{1,8}_[A-Za-z0-9]{6,40}$/.test(id);
  const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() && value.length <= 4000 ? value.trim() : undefined);

  switch (proposed.type) {
    case 'thread.opened': {
      const body = text(proposed.comment?.text);
      const given = anchorOf(proposed.thread?.anchor, state);
      // Ask mine instead: where it points is rebuilt from the asker's own checkout, and it carries no drawings.
      const from = proposed.thread?.askedFrom;
      const anchor = given && from !== undefined ? askedAnchor(state, given) : given;
      if (!idOk(proposed.thread?.id) || !idOk(proposed.comment?.id) || proposed.thread.id === proposed.comment.id || idHeld(state, proposed.thread.id) || idHeld(state, proposed.comment.id)) return 'Bad or reused id.';
      if (!body) return 'A comment needs text, at most 4000 characters.';
      if (!anchor) return 'The comment is not attached to a known lane.';
      const versionId = anchor.web?.versionId ?? state.laneVersions[anchor.laneId]?.at(-1);
      // Drawings the comment is about: only ones that exist, and not more than a handful.
      const drawn = from === undefined && Array.isArray(proposed.thread.strokes) ? proposed.thread.strokes.filter((id): id is string => typeof id === 'string' && state.strokes[id]?.anchor.laneId === anchor.laneId).slice(0, 20) : [];
      // Ask mine instead: only on the asker's own checkout of the same repository as the thread it repeats.
      if (from !== undefined && (me.kind !== 'person' || !idOk(from) || !mayAskInstead(state, from, anchor.laneId, (lane) => ownsLane(lane, judged, here)))) return 'Ask mine instead opens a thread on your own checkout of the same project.';
      return {
        type: 'thread.opened',
        thread: { id: proposed.thread.id, anchor, status: 'open', ...(versionId ? { versionId } : {}), ...(drawn.length ? { strokes: drawn } : {}), ...(from !== undefined ? { askedFrom: from } : {}), createdAt: now },
        comment: { id: proposed.comment.id, threadId: proposed.thread.id, author: me, text: body, mentions: parseMentions(body), createdAt: now },
      };
    }
    case 'comment.added': {
      const body = text(proposed.comment?.text);
      if (!idOk(proposed.comment?.id) || idHeld(state, proposed.comment.id)) return 'Bad or reused id.';
      if (!state.threads[proposed.comment.threadId]) return 'There is no such thread.';
      if (!body) return 'A comment needs text, at most 4000 characters.';
      return { type: 'comment.added', comment: { id: proposed.comment.id, threadId: proposed.comment.threadId, author: me, text: body, mentions: parseMentions(body), createdAt: now } };
    }
    case 'thread.resolved':
    case 'thread.reopened':
    case 'thread.released': {
      if (!state.threads[proposed.threadId]) return 'There is no such thread.';
      if (me.kind !== 'person' || !mayChangeThread(state, proposed.threadId, judged, here, canvasOwner)) return 'Only whoever started this thread, the owner of its Mac, or the canvas’s owner can change it.';
      return proposed.type === 'thread.released' ? { type: 'thread.released', threadId: proposed.threadId, released: proposed.released === true } : { type: proposed.type, threadId: proposed.threadId };
    }
    case 'grant.changed': {
      // Only a Mac's owner says what others may do on it.
      const owns = me.kind === 'person' && typeof proposed.host === 'string' && (isMyHost(here, proposed.host) ? (here.owners?.has(judged) ?? false) : Object.values(state.lanes).some((lane) => lane.host === proposed.host && lane.owner === judged));
      if (!owns) return 'Only the owner of that Mac can change who may use it.';
      if (typeof proposed.person !== 'string' || proposed.person.length < 3 || proposed.person.length > 60) return 'No such person.';
      if (proposed.level !== 1 && proposed.level !== 2 && proposed.level !== 3) return 'A level is 1, 2 or 3.';
      const signed = deviceSigOf(proposed.signed);
      return { type: 'grant.changed', host: proposed.host, person: proposed.person, level: proposed.level, ...(signed ? { signed } : {}) };
    }
    case 'comment.answered': {
      const comment = state.comments[proposed.commentId];
      const lane = state.lanes[state.threads[comment?.threadId ?? '']?.anchor.laneId ?? ''];
      if (!comment || !lane) return 'There is no such comment.';
      if (me.kind !== 'person' || !ownsLane(lane, judged, here)) return 'Only the owner of that Mac can answer this.';
      if (proposed.answer !== 'approved' && proposed.answer !== 'rejected') return 'The answer is approved or rejected.';
      return { type: 'comment.answered', commentId: proposed.commentId, answer: proposed.answer };
    }
    case 'thread.seen':
      return state.threads[proposed.threadId] ? { type: 'thread.seen', threadId: proposed.threadId } : 'There is no such thread.';
    case 'stroke.added': {
      const s = proposed.stroke;
      const anchor = anchorOf(s?.anchor, state);
      if (!idOk(s?.id) || idHeld(state, s.id)) return 'Bad or reused id.';
      if (!anchor) return 'The drawing is not attached to a known lane.';
      if (!Array.isArray(s.points) || s.points.length < 1 || s.points.length > 5000) return 'A drawing needs 1 to 5000 points.';
      const points = s.points.map((p) => [Number(p?.[0]), Number(p?.[1]), Number(p?.[2] ?? 0.5)] as [number, number, number]);
      if (points.some((p) => p.some((n) => !Number.isFinite(n)))) return 'A drawing has a point that is not a number.';
      if (typeof s.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(s.color)) return 'The colour must look like #rrggbb.';
      const width = Number(s.width);
      if (!(width >= 0.5 && width <= 40)) return 'The width must be between 0.5 and 40.';
      return { type: 'stroke.added', stroke: { id: s.id, anchor, points, color: s.color.toLowerCase(), width, author: me, createdAt: now } };
    }
    case 'stroke.removed': {
      const stroke = state.strokes[proposed.strokeId];
      if (!stroke) return 'There is no such drawing.';
      if (me.kind !== 'person' || !mayRemoveMark(stroke.author, judged, here, canvasOwner)) return 'Only whoever drew it, or the canvas’s owner, can remove a drawing.';
      return { type: 'stroke.removed', strokeId: stroke.id };
    }
    case 'media.added': {
      const m = proposed.media;
      if (!idOk(m?.id) || idHeld(state, m.id)) return 'Bad or reused id.';
      if (typeof m.laneId !== 'string' || !state.lanes[m.laneId]) return 'The picture is not attached to a known lane.';
      const place = m.place as unknown as Record<string, unknown> | undefined;
      if (!place || !['grid', 'flows', 'map', 'play', 'full'].includes(String(place.view)) || ![place.x, place.y, place.width].every((n) => Number.isFinite(n)) || !((place.width as number) > 0)) return 'The picture needs a place: a view, x, y and a width.';
      const image = m.image as unknown as Record<string, unknown> | undefined;
      if (!image || typeof image.hash !== 'string' || !hasImage(image.hash)) return 'Upload the picture first: its hash is not known here.';
      if (![image.width, image.height, image.scale].every((n) => Number.isFinite(n) && (n as number) > 0)) return 'The picture needs its width, height and scale.';
      return {
        type: 'media.added',
        media: {
          id: m.id, laneId: m.laneId, place: { view: place.view as 'grid', x: place.x as number, y: place.y as number, width: place.width as number },
          image: { hash: image.hash, width: image.width as number, height: image.height as number, scale: image.scale as number }, author: me, createdAt: now,
        },
      };
    }
    case 'media.removed': {
      const media = state.media[proposed.mediaId];
      if (!media) return 'There is no such picture.';
      if (me.kind !== 'person' || !mayRemoveMark(media.author, judged, here, canvasOwner)) return 'Only whoever added it, or the canvas’s owner, can remove a picture.';
      return { type: 'media.removed', mediaId: media.id };
    }
    case 'iteration.asked': {
      // Takes start several agent runs on the lane's Mac: only for people who may prompt its agent.
      const i = proposed.iteration;
      const lane = state.lanes[typeof i?.laneId === 'string' ? i.laneId : ''];
      const body = text(i?.prompt);
      const short = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : undefined);
      const screenId = short(i?.anchor?.screenId), stateId = short(i?.anchor?.stateId);
      if (!idOk(i?.id) || idHeld(state, i.id)) return 'Bad or reused id.';
      if (!lane) return 'There is no such lane.';
      if (!screenId) return 'Say which screen to try.';
      if (!body) return 'Say what to try, in at most 4000 characters.';
      if (!Number.isInteger(i.count) || i.count < 2 || i.count > 4) return 'Ask for 2 to 4 takes.';
      if (me.kind !== 'person' || levelOn(state, lane, judged, here) < 2) return 'Only people who may prompt this Mac’s agent can ask for takes.';
      return { type: 'iteration.asked', iteration: { id: i.id, laneId: lane.id, anchor: { screenId, ...(stateId ? { stateId } : {}) }, prompt: body, count: i.count } };
    }
    case 'iteration.decided': {
      const it = state.iterations[proposed.iterationId];
      if (!it) return 'There is no such iteration.';
      if (it.status === 'picked' || it.status === 'dropped' || it.status === 'failed') return 'This iteration is over.';
      if (me.kind !== 'person' || levelOn(state, state.lanes[it.laneId], judged, here) < 2) return 'Only people who may prompt this Mac’s agent can pick.';
      if (proposed.takeId === null) return { type: 'iteration.decided', iterationId: it.id, takeId: null };
      const take = it.takes.find((t) => t.id === proposed.takeId);
      if (!take) return 'There is no such take.';
      if (take.status !== 'ready') return 'That take is not ready.';
      return { type: 'iteration.decided', iterationId: it.id, takeId: take.id };
    }
    case 'agent.wakeAsked': {
      // Waking runs the agent on the lane's Mac: only for people who may start processes there.
      const lane = state.lanes[typeof proposed.laneId === 'string' ? proposed.laneId : ''];
      if (!lane) return 'There is no such lane.';
      if (me.kind !== 'person' || levelOn(state, lane, judged, here) < 3) return 'Only people who may start processes on this Mac can wake its agent.';
      return { type: 'agent.wakeAsked', laneId: lane.id, ...(proposed.agent === 'codex' || proposed.agent === 'claude' ? { agent: proposed.agent } : {}) };
    }
    case 'approval.answered': {
      // Letting an agent do something on a Mac is its owner's alone, never granted to anyone else.
      const a = state.approvals[typeof proposed.requestId === 'string' ? proposed.requestId : ''];
      if (!a) return 'There is no such request.';
      if (a.answer) return 'That request was already answered.';
      if (me.kind !== 'person' || !ownsLane(state.lanes[a.laneId], judged, here)) return 'Only the owner of this Mac can allow what its agent does.';
      if (proposed.answer !== 'allow' && proposed.answer !== 'deny') return 'Answer allow or deny.';
      const signed = deviceSigOf(proposed.signed);
      return { type: 'approval.answered', requestId: a.id, answer: proposed.answer, ...(signed ? { signed } : {}) };
    }
    case 'device.offered': {
      // A browser offers its own key, for the person signed in on it. Which Macs trust it is up to their owners.
      const publicKey = deviceKeyOf(proposed.publicKey);
      const name = typeof proposed.name === 'string' ? proposed.name.trim().slice(0, 60) : '';
      if (me.kind !== 'person') return 'Only a person’s browser can offer itself.';
      if (typeof proposed.deviceId !== 'string' || !/^dv_[0-9a-f]{24}$/.test(proposed.deviceId) || !publicKey) return 'That is not a browser key.';
      // Its id is its key's and its person's: nobody offers another person's browser before them.
      if (proposed.deviceId !== deviceIdFor(publicKey, me.id)) return 'That browser’s id is not its key’s.';
      if (state.devices?.[proposed.deviceId]) return 'This browser was offered already.';
      if (idHeld(state, proposed.deviceId)) return 'Bad or reused id.';
      // Browsers offered before ids were their person's too cannot sign anything now, so they do not count.
      if (Object.values(state.devices ?? {}).filter((d) => d.personId === me.id && d.id === deviceIdFor(d.publicKey, d.personId)).length >= 20) return 'Too many browsers. Remove some on your Macs first.';
      return { type: 'device.offered', personId: me.id, deviceId: proposed.deviceId, publicKey, name: name || 'A browser' };
    }
    case 'run.allowed':
    case 'run.declined': {
      // Running a change is starting a process on that Mac: its owner alone answers. The Mac checks again itself.
      const laneId = typeof proposed.laneId === 'string' ? proposed.laneId : '';
      const run = state.runs?.[laneId];
      const lane = state.lanes[laneId] ?? state.lanes[laneOfTake(state, laneId) ?? ''];
      if (!run || !lane) return 'Nothing is waiting to run there.';
      if (run.versionId !== proposed.versionId) return 'That change is not the one waiting any more.';
      if (proposed.type === 'run.declined' && !state.lanes[laneId]) return 'A take is not said no to: leave it unpicked.';
      if (me.kind !== 'person' || !ownsLane(lane, judged, here)) return 'Only the owner of that Mac answers whether a change runs on it.';
      const firstOnly = proposed.type === 'run.allowed' && proposed.firstBuild === true;
      const back = proposed.type === 'run.allowed' && !firstOnly && proposed.back === true;
      const open = firstOnly ? run.firstBuild === true && run.allowedAt === undefined : back ? runDeclined(run) || (run.guarded === true && runOpen(run)) : proposed.type === 'run.allowed' ? runOpen(run) || runDeclined(run) : runOpen(run);
      if (!open) return 'That change is not the one waiting any more.';
      // While a chat still works on the change, a yes (or Build it after all, or Back to normal) would be for files it is
      // still changing: asked again when it stops. The reducer refuses it too.
      if (proposed.type === 'run.allowed' && !firstOnly && run.working) return 'A chat is still working on this change. Answer when it stops.';
      const signed = deviceSigOf(proposed.signed);
      // Bound to the card it was given on, as it was then. A signed answer says so itself (the signature covers it);
      // one from the Mac's own page, taken at once, is for the card as it is now.
      const time = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
      const card = signed ? time(proposed.card) : time(proposed.card) ?? run.at;
      const after = signed || proposed.card !== undefined ? time((proposed as { after?: unknown }).after) : run.declinedAt;
      if (signed && card === undefined) return 'This page is older than its Mac. Reload it, then answer again.';
      if (card !== run.at || (proposed.type === 'run.allowed' && after !== run.declinedAt)) return 'That card changed since. Look at it again, then answer.';
      return {
        type: proposed.type, laneId, versionId: run.versionId, ...(firstOnly ? { firstBuild: true as const } : {}), ...(back ? { back: true as const } : {}),
        card, ...(proposed.type === 'run.allowed' && after !== undefined ? { after } : {}), ...(signed ? { signed } : {}),
      } as Op;
    }
    case 'lane.chatShared': {
      const lane = state.lanes[typeof proposed.laneId === 'string' ? proposed.laneId : ''];
      if (!lane) return 'There is no such lane.';
      if (me.kind !== 'person' || !ownsLane(lane, judged, here)) return 'Only the owner of this Mac can share its conversation.';
      return { type: 'lane.chatShared', laneId: lane.id, shared: proposed.shared === true };
    }
    default:
      return 'A canvas cannot send this.';
  }
}

/** Keeps only the anchor fields we know, and only for a lane that exists. */
function anchorOf(input: unknown, state: CanvasState): Anchor | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const a = input as Record<string, unknown>;
  if (typeof a.laneId !== 'string' || !state.lanes[a.laneId]) return undefined;
  const short = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : undefined);
  const anchor: Anchor = { laneId: a.laneId };
  const screenId = short(a.screenId), stateId = short(a.stateId), element = typeof a.element === 'string' && a.element.length <= 500 ? a.element : undefined;
  if (a.appearance !== undefined && a.appearance !== 'light' && a.appearance !== 'dark') return undefined;
  if (a.appearance) anchor.appearance = a.appearance;
  if (screenId) anchor.screenId = screenId;
  if (stateId) anchor.stateId = stateId;
  if (element) anchor.element = element;
  const size = short(a.size);
  if (size) anchor.size = size.slice(0, 40);
  const w = a.web as Anchor['web'];
  if (w) {
    const recipe = state.maps[a.laneId]?.screens.find(s => s.id === screenId)?.states.find(s => s.id === stateId)?.web;
    if (!recipe || typeof w.path !== 'string' || !/^\/(?!\/)/.test(w.path) || /[\\\r\n]/.test(w.path) || w.path.length > 2048 || !w.viewport || !w.scroll || !w.rect) return undefined;
    if (![w.viewport.width, w.viewport.height].every(n => Number.isInteger(n) && n >= 240 && n <= 3840)) return undefined;
    if (![w.scroll.x, w.scroll.y, w.rect.x, w.rect.y, w.rect.width, w.rect.height].every(n => Number.isFinite(n) && Math.abs(n) <= 10_000_000) || w.rect.width < 0 || w.rect.height < 0) return undefined;
    anchor.web = { path: w.path, viewport: { width: w.viewport.width, height: w.viewport.height }, scroll: { x: w.scroll.x, y: w.scroll.y }, rect: { x: w.rect.x, y: w.rect.y, width: w.rect.width, height: w.rect.height }, ...(typeof w.label === 'string' ? { label: w.label.slice(0, 200) } : {}) };
    if (w.mode === 'saved' || w.mode === 'live') anchor.web.mode = w.mode;
    if (w.versionId && state.versions[w.versionId]?.laneId === a.laneId) anchor.web.versionId = w.versionId;
    if (w.referenceFrameId) {
      const frame = state.frames[w.referenceFrameId];
      if (w.mode !== 'saved' || !frame || frame.web?.path !== w.path || frame.laneId !== a.laneId || frame.subject.screenId !== screenId || frame.subject.stateId !== stateId || frame.source !== 'web' || (frame.subject.appearance ?? 'light') !== (anchor.appearance ?? 'light')) return undefined;
      const viewport = frame.viewport ?? frame.web?.viewport;
      if (!viewport || viewport.width !== w.viewport.width || viewport.height !== w.viewport.height) return undefined;
      anchor.web.referenceFrameId = frame.id;
      anchor.web.versionId = frame.versionId;
    }

  }
  const flowId = short(a.flowId);
  if (flowId && Number.isInteger(a.stepIndex) && (a.stepIndex as number) >= 0) {
    anchor.flowId = flowId;
    anchor.stepIndex = a.stepIndex as number;
  }
  const place = a.place as Record<string, unknown> | undefined;
  if (place && ['grid', 'flows', 'map', 'play', 'full'].includes(String(place.view)) && Number.isFinite(place.x) && Number.isFinite(place.y)) {
    anchor.place = { view: place.view as 'grid', x: place.x as number, y: place.y as number };
  }
  return anchor;
}
