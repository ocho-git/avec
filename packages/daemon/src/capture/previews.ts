import { withAppearance } from './appearance.ts';
// Takes one still per state of the screen map by opening that state's `#Preview` in the preview host.
// The host runs the real view in the simulator, so a preview still gets the same picture and the same
// accessibility tree as a flow step: it has element regions to pin comments to (docs/build/M3-stills.md).
import { own, captureAppearances, subjectKey, type Id, type Lane, type ScreenMap } from '@avec/protocol';
import type { PointRect } from './hot.ts';
import { promptAnswers } from './alerts.ts';
import type { Store } from '../store.ts';
import { profile, type Records } from './coverage.ts';
import { Stills } from './stills.ts';
import { captureTall } from './tall.ts';
import type { ScreenCapture, Simulator } from './simulator.ts';

const dropped = new Error('A newer change came first.');

/** A Thursday morning, 9:41 in Amsterdam, used when the map names no moment of its own. */
export const defaultClock = '2026-01-15T09:41:00+01:00';

/** Opens every state's preview in the host, one after another, and logs a frame for each. */
/**
 * `hot`: the host already runs the new code (hot.ts). Each state is opened in it rather than launched, so the reloaded
 * code stays loaded, and the host is left running. Coverage records stay those of the last build.
 */
export async function capturePreviews(store: Store, lane: Lane, map: ScreenMap, sim: Simulator, coverage?: { records: Records; app: string }, baseline?: Id, capturedVersion?: Id, hot?: { open(preview: { file: string; name: string }): Promise<PointRect[] | void>; stale?: () => boolean; only?: Set<string>; join?: (key: string, shot: ScreenCapture, live: PointRect[]) => Promise<Partial<ScreenCapture> | string> }): Promise<{ frames: Id[]; problems: string[]; dropped?: true }> {
  const host = map.app.previewHost;
  if (!host) return { frames: [], problems: [] };
  const versionId = capturedVersion ?? store.state.laneVersions[lane.id]?.at(-1);
  if (!versionId) throw new Error('The lane has no version to attach stills to.');
  return sim.queue.run(async () => {
    await sim.ready();
    // Prompts are answered as the map says (alerts.ts); what can be set beforehand is, for the host's bundle.
    if (hot) sim.denied = promptAnswers(map.app.launch?.deny).shapes;
    else if (typeof sim.presetPrivacy === 'function') await sim.presetPrivacy(host.bundleId, map.app.launch ?? {});
    const problems: string[] = [];
    const stills = new Stills(store, lane, versionId, baseline);
    const tree = own(store.state.versions, versionId)?.tree;
    // A fixed moment for every preview, so sample data that says "15 minutes ago" always shows the same clock time.
    const now = map.app.clock ?? defaultClock;
    // If the app itself is in front, iOS adds a "back to <app>" link to the status bar of whatever opens next,
    // and it ends up in the first still. So the app is closed and the home screen brought forward first.
    if (!hot) {
      if (map.app.bundleId) await sim.simctl('terminate', sim.udid, map.app.bundleId).catch(() => undefined);
      await sim.simctl('launch', sim.udid, 'com.apple.springboard').catch(() => undefined);
    }
    try {
    // `only`: just these pictures, by subject. An appearance with none of them is not switched to.
    const wanted = (appearance: 'light' | 'dark', screenId: string, stateId: string) => !hot?.only || hot.only.has(subjectKey({ screenId, stateId, appearance }));
    for (const appearance of captureAppearances(map)) {
    if (!map.screens.some((screen) => screen.states.some((state) => state.preview && wanted(appearance, screen.id, state.id)))) continue;
    await withAppearance(sim, appearance, async () => {
    for (const screen of map.screens) {
      for (const state of screen.states) {
        if (!state.preview || !wanted(appearance, screen.id, state.id)) continue;
        // Taken in the background and something newer came: stop here. What is in the log stays.
        if (hot?.stale?.()) throw dropped;
        const key = subjectKey({ screenId: screen.id, stateId: state.id, appearance });
        // A fresh launch per preview: nothing carries over from the one before.
        // The app's counters for this one launch: which code ran to draw this state.
        const counters = coverage && tree && !hot ? profile() : undefined;
        // One state that fails is said and skipped; the others are still taken.
        try {
          let live: PointRect[] = [];
          if (hot) live = (await hot.open(state.preview)) ?? [];
          else await sim.simctlWith(counters?.env ?? {}, 'launch', '--terminate-running-process', sim.udid, host.bundleId, '-previewFile', state.preview.file, '-previewName', state.preview.name, '-avecNow', now);
          // A newly installed app can take seconds to draw its first screen, and a blank screen holds still just
          // as well as a finished one. So wait until something with a name is on it.
          // The host answers an open once it has drawn the state, so an exact still does not wait for it again.
          const drawn = Date.now() + 10_000;
          let empty = hot?.join ? false : !(await sim.tree()).regions.length;
          while (empty && Date.now() < drawn) {
            await new Promise((resolve) => setTimeout(resolve, 300));
            empty = !(await sim.tree()).regions.length;
          }
          // The whole screen, scrolled and stitched when its content goes on below the fold; with `join`, one picture
          // of the first screen, which `join` makes the exact still from (exact.ts).
          let shot = hot?.join ? await sim.capture(250) : await captureTall(sim, 900);
          // A host that crashed while drawing leaves the home screen: that is no still of this state.
          // For an exact still the pass checks the host once at its end: a home screen never matches a preview.
          if (!hot?.join && await hostGone(sim, host.bundleId)) {
            coverage?.records.drop(key);
            problems.push(`${screen.id}/${state.id}: the preview host stopped while drawing this state. No still was kept.`);
            continue;
          }
          if (counters && coverage && tree) {
            const ran = await counters.read(coverage.app, lane.repoRoot);
            // A still with nothing on it is kept, but not believed: no record, so it is taken again next time.
            if (ran && shot.regions.length) coverage.records.put(key, tree, ran);
            else coverage.records.drop(key);
          }
          if (!shot.regions.length) problems.push(`${screen.id}/${state.id}: nothing with a name was on screen after ten seconds. The still may be blank.`);
          if (shot.regions.some((r) => r.identifier === 'AvecPreviewHost.notFound')) {
            coverage?.records.drop(key);
            problems.push(`${screen.id}/${state.id}: there is no preview named "${state.preview.name}" in ${state.preview.file}.`);
            continue;
          }
          if (hot?.join) {
            const joined = await hot.join(key, shot, live);
            if (typeof joined === 'string') {
              problems.push(`${screen.id}/${state.id}: ${joined}`);
              continue;
            }
            shot = { ...shot, ...joined };
          }
          stills.add({
            subject: { screenId: screen.id, stateId: state.id, appearance }, source: 'preview',
            title: screen.states.length > 1 ? `${screen.title}: ${state.title}` : screen.title,
            png: shot.png, screen: shot.screen, regions: shot.regions, ...(screen.source ? { sourceFile: screen.source } : {}), ...(shot.pinned ? { pinned: shot.pinned } : {}),
          });
        } catch (error) {
          coverage?.records.drop(key);
          problems.push(`${screen.id}/${state.id}: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          // The counters' folder goes whatever happened.
          counters?.done();
        }
      }
    }
    });
    }
    } catch (error) {
      if (error !== dropped) throw error;
      return { frames: await stills.done(), problems, dropped: true as const };
    } finally {
      // The host is not left running, whatever happened, unless it holds reloaded code.
      if (!hot) await sim.simctl('terminate', sim.udid, host.bundleId).catch(() => undefined);
    }
    const frames = await stills.done();
    return { frames, problems };
  });
}

/**
 * Whether the preview host is no longer running, as the simulator's launchd lists apps. Only a list that names
 * apps counts: when it cannot be read, the still is kept as before.
 */
async function hostGone(sim: Simulator, bundleId: string): Promise<boolean> {
  try {
    const { stdout } = await sim.simctl('spawn', sim.udid, 'launchctl', 'list');
    return stdout.includes('UIKitApplication:') && !stdout.includes(`UIKitApplication:${bundleId}`);
  } catch {
    return false;
  }
}
