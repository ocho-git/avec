import type { MapScreen, ScreenMap } from './map.ts';

/** Group examples without rewriting their IDs, recipes, comments or history. */
export function webTemplateGroups(map: ScreenMap | undefined): Map<string, MapScreen[]> {
  const groups = new Map<string, MapScreen[]>();
  for (const screen of map?.screens ?? []) {
    if (!screen.webTemplate || !screen.states.some(s => s.web)) continue;
    const examples = groups.get(screen.webTemplate) ?? [];
    examples.push(screen); groups.set(screen.webTemplate, examples);
  }
  return groups;
}

export function representativeWebScreens(map: ScreenMap | undefined, choices: Readonly<Record<string, string>> = {}, retained: ReadonlySet<string> = new Set()): Set<string> {
  const selected = new Set<string>();
  const groups = webTemplateGroups(map);
  for (const screen of map?.screens ?? []) if (!screen.webTemplate || retained.has(screen.id)) selected.add(screen.id);
  for (const [template, examples] of groups) {
    selected.add((examples.find(s => s.id === choices[template]) ?? examples[0])!.id);
  }
  return selected;
}
