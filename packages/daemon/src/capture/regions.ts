// Turns a simulator's accessibility tree into the element regions of a still.
// What spike 3 found (docs/spikes/3-ios-flow.md): the tree is flat, and it includes things that are
// not on screen, system chrome, and identifiers that are not ours.
import type { ElementRegion, Rect } from '@avec/protocol';

/** A node as serve-sim's `/ax` endpoint returns it. */
export interface AxNode {
  type?: string;
  AXLabel?: string | null;
  AXUniqueId?: string | null;
  AXValue?: string | null;
  frame?: Rect;
  children?: AxNode[];
}

/** Identifiers that come from the system, not from the app's own `Screen.element` convention. */
const systemIdentifier = /^(VKPointFeature|[a-z0-9]+(\.[a-z0-9]+)*$|\d+ of \d+ )/;
/** Status bar and Dynamic Island items, by their labels. */
const systemLabel = /^(Dynamic Island|Cellular|\d+% battery power|Return to )/;

export function isOurs(identifier: string): boolean {
  // Ours look like `NearbySheet.menuButton`: a capitalised screen, a dot, an element. SF Symbol names
  // (`magnifyingglass`, `arrowtriangle.up.fill`) are all lower case; MapKit and the status bar have their own.
  return /^[A-Z][A-Za-z0-9]*\.[A-Za-z]/.test(identifier) && !systemIdentifier.test(identifier);
}

/**
 * Every element worth naming, with its frame exactly as the tree reports it: not clipped, and including
 * elements that are off screen. Stitching a tall still needs these; a single still clips them (see `regionsFrom`).
 */
export function namedElements(tree: AxNode[]): { screen: { width: number; height: number }; elements: ElementRegion[] } {
  const root = tree[0];
  const screen = { width: root?.frame?.width ?? 0, height: root?.frame?.height ?? 0 };
  const elements: ElementRegion[] = [];
  const walk = (nodes: AxNode[] | undefined, parent?: string) => {
    for (const node of nodes ?? []) {
      let childParent = parent;
      if (node !== root && node.frame) {
        const label = node.AXLabel?.trim() || undefined;
        const identifier = node.AXUniqueId && isOurs(node.AXUniqueId) ? node.AXUniqueId : undefined;
        if (identifier || (label && !systemLabel.test(label))) {
          childParent = identifier ?? parent;
          elements.push({
            ...(parent && parent !== identifier ? { parent } : {}),
            ...(identifier ? { identifier } : {}),
            ...(label ? { label } : {}),
            kind: node.type ?? 'Element',
            ...(node.AXValue ? { value: String(node.AXValue) } : {}),
            frame: { ...node.frame },
          });
        }
      }
      walk(node.children, childParent);
    }
  };
  walk(tree);
  return { screen, elements };
}

/** Clips elements to an area, drops what is outside it or covers all of it, merges shared identifiers, small ones last. */
export function regionsWithin(elements: ElementRegion[], area: { width: number; height: number }): ElementRegion[] {
  const regions: ElementRegion[] = [];
  for (const element of elements) {
    const x = Math.max(0, element.frame.x), y = Math.max(0, element.frame.y);
    const width = Math.min(area.width, element.frame.x + element.frame.width) - x;
    const height = Math.min(area.height, element.frame.y + element.frame.height) - y;
    if (width < 2 || height < 2) continue;
    if (width >= area.width && height >= area.height) continue;
    regions.push({ ...element, frame: { x: round(x), y: round(y), width: round(width), height: round(height) } });
  }
  const merged = mergeByIdentifier(regions);
  merged.sort((a, b) => b.frame.width * b.frame.height - a.frame.width * a.frame.height);
  return merged;
}

/** The screen size in points and the regions worth showing, small ones last so they sit above large ones. */
export function regionsFrom(tree: AxNode[]): { screen: { width: number; height: number }; regions: ElementRegion[] } {
  const { screen, elements } = namedElements(tree);
  return { screen, regions: regionsWithin(elements, screen) };
}

const round = (n: number) => Math.round(n * 100) / 100;

/** A short fingerprint of what is on screen, to tell when a screen has stopped changing. */
export function fingerprint(regions: ElementRegion[]): string {
  // The value is part of it: a toggle that flips keeps its name and its place, and only its value changes.
  return regions.map((r) => `${r.identifier ?? r.label}=${r.value ?? ''}@${Math.round(r.frame.x)},${Math.round(r.frame.y)},${Math.round(r.frame.width)},${Math.round(r.frame.height)}`).join('|');
}

/**
 * A name set on a group lands on every element inside it (an edge marker is a picture, an arrow and a "+1",
 * all with the marker's name). Elements that share one of our identifiers become one region around them all.
 */
export function mergeByIdentifier(regions: ElementRegion[]): ElementRegion[] {
  const byName = new Map<string, ElementRegion[]>();
  const out: ElementRegion[] = [];
  for (const region of regions) {
    if (!region.identifier) out.push(region);
    else byName.set(region.identifier, [...(byName.get(region.identifier) ?? []), region]);
  }
  for (const [identifier, parts] of byName) {
    if (parts.length === 1) { out.push(parts[0]!); continue; }
    const x = Math.min(...parts.map((p) => p.frame.x)), y = Math.min(...parts.map((p) => p.frame.y));
    const right = Math.max(...parts.map((p) => p.frame.x + p.frame.width)), bottom = Math.max(...parts.map((p) => p.frame.y + p.frame.height));
    const labels = [...new Set(parts.map((p) => p.label).filter((l): l is string => !!l))];
    const kinds = new Set(parts.map((p) => p.kind));
    const value = parts.find((p) => p.value)?.value;
    out.push({
      identifier,
      ...(parts[0]?.parent && parts.every(p => p.parent === parts[0]!.parent) ? { parent: parts[0].parent } : {}),
      ...(labels.length ? { label: labels.join(', ') } : {}),
      kind: kinds.size === 1 ? parts[0]!.kind : 'Group',
      ...(value ? { value } : {}),
      frame: { x: round(x), y: round(y), width: round(right - x), height: round(bottom - y) },
    });
  }
  return out;
}
