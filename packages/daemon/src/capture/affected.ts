// After a turn, which stills need taking again? Only the screens whose own source file changed,
// unless something shared changed, in which case everything might look different.
import type { ChangedFile, ScreenMap } from '@avec/protocol';

export interface Affected {
  /** True when every still should be taken again. */
  all: boolean;
  /** Otherwise: the ids of the screens to take again. */
  screens: Set<string>;
}

/** Files that cannot change what the app looks like. */
const inert = /(^|\/)(\.avec\/|docs\/)|\.(md|txt)$|(^|\/)\.gitignore$/;

export function affectedBy(map: ScreenMap, files: ChangedFile[]): Affected {
  const bySource = new Map<string, string[]>();
  for (const screen of map.screens) {
    if (screen.source) bySource.set(screen.source, [...(bySource.get(screen.source) ?? []), screen.id]);
  }
  const screens = new Set<string>();
  for (const file of files) {
    if (inert.test(file.path)) continue;
    const owners = bySource.get(file.path);
    // A file no screen owns (a shared component, the theme, a model, an asset) can touch any screen.
    if (!owners) return { all: true, screens: new Set(map.screens.map((s) => s.id)) };
    for (const id of owners) screens.add(id);
  }
  return { all: false, screens };
}

/** The part of the map to capture: the affected screens, and the flows that pass through one of them. */
export function narrow(map: ScreenMap, affected: Affected): ScreenMap {
  if (affected.all) return map;
  return {
    ...map,
    screens: map.screens.filter((s) => affected.screens.has(s.id)),
    flows: map.flows.filter((flow) => flow.steps.some((step) => affected.screens.has(step.screen))),
  };
}
