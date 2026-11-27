// Which element regions of a still can be pointed at. Pure.
// The accessibility tree is flat and lists things that are off screen, behind the screen,
// or not ours at all (the status bar, map features). This keeps what a person can see and name.
import type { ElementRegion, Platform, Rect } from '@avec/protocol';
import type { Point, Size } from './viewport/math.ts';

export interface VisibleRegion {
  parent?: string;
  component?: string;
  source?: string;
  classes?: string;
  /** Position in the frame's own `regions` list. */
  index: number;
  web?: import('@avec/protocol').WebAnchor;
  kind: string;
  label?: string;
  value?: string;
  /** Only identifiers that follow our `Screen.element` convention. System ones are left out. */
  identifier?: string;
  /** Clipped to the screen, in points. This is what is outlined. */
  rect: Rect;
  /** As reported, in points. */
  frame: Rect;
}

/** The part of `r` inside a screen of `size`, or null when less than a point of it shows. */
export function clipToScreen(r: Rect, size: Size): Rect | null {
  const x0 = Math.max(0, r.x);
  const y0 = Math.max(0, r.y);
  const x1 = Math.min(size.width, r.x + r.width);
  const y1 = Math.min(size.height, r.y + r.height);
  if (x1 - x0 <= 1 || y1 - y0 <= 1) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * True for identifiers written by us: `Screen.element`, with more dotted parts allowed
 * (`NearbySheet.incidentRow.599c…`). SF Symbol names (`magnifyingglass`, `arrowtriangle.up.fill`),
 * MapKit classes (`VKPointFeature`) and status bar descriptions (`3 of 3 Wi-Fi bars`) are not.
 */
export function isOwnIdentifier(identifier: string | undefined | null): identifier is string {
  return typeof identifier === 'string' && /^[A-Z][A-Za-z0-9]*\.[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(identifier);
}

/** Height of the iOS status bar band, in points. Elements wholly inside it belong to the system. */
const IOS_STATUS_BAR = 54;

/** True for elements that are on the still but are not part of the app. */
function isSystemElement(region: ElementRegion, rect: Rect, platform: Platform): boolean {
  if (isOwnIdentifier(region.identifier)) return false;
  // MapKit and other framework internals name their elements after a class: VKPointFeature, UIKeyboard…
  if (region.identifier && /^(VK|MK|UI|_UI|NS|SB)[A-Z]\w*$/.test(region.identifier)) return true;
  if (platform === 'ios' && rect.y + rect.height <= IOS_STATUS_BAR) return true;
  return false;
}

/**
 * The regions of a still that can be hovered and selected, smallest first, so the first one
 * that contains a point is the most specific.
 */
export function visibleRegions(regions: readonly ElementRegion[], size: Size, platform: Platform = 'ios'): VisibleRegion[] {
  const out: VisibleRegion[] = [];
  regions.forEach((region, index) => {
    const rect = clipToScreen(region.frame, size);
    if (!rect) return;
    // A region that covers the whole screen says nothing and would swallow every click.
    if (rect.width >= size.width && rect.height >= size.height) return;
    if (isSystemElement(region, rect, platform)) return;
    const v: VisibleRegion = { parent: region.parent, component: region.component, source: region.source, ...(region.classes ? { classes: region.classes } : {}), index, kind: region.kind, rect, frame: region.frame };
    if (region.label) v.label = region.label;
    if (region.value) v.value = region.value;
    if (platform === 'web' || isOwnIdentifier(region.identifier)) v.identifier = region.identifier;
    out.push(v);
  });
  return out.sort((a, b) => a.rect.width * a.rect.height - b.rect.width * b.rect.height || a.index - b.index);
}

/** The most specific region under a point (in points of the still). Prefers one with an identifier when two are the same element. */
export function regionAt(regions: readonly VisibleRegion[], p: Point): VisibleRegion | null {
  let hit: VisibleRegion | null = null;
  for (const r of regions) {
    if (p.x < r.rect.x || p.y < r.rect.y || p.x > r.rect.x + r.rect.width || p.y > r.rect.y + r.rect.height) continue;
    if (!hit) {
      hit = r;
      if (hit.identifier) return hit;
      continue;
    }
    // A text field and its text report almost the same box. Take the one we can pin to.
    const near = r.rect.width * r.rect.height <= hit.rect.width * hit.rect.height * 1.25;
    if (!near) break;
    if (r.identifier) return r;
  }
  return hit;
}

/** Page elements, by tag, in words. Roles and iOS kinds are left to the generic rule. */
const TAGS: Record<string, string> = {
  a: 'Link', button: 'Button', img: 'Image', input: 'Field', textarea: 'Field', select: 'Menu',
  h1: 'Heading', h2: 'Heading', h3: 'Heading', h4: 'Heading', h5: 'Heading', h6: 'Heading',
  p: 'Text', span: 'Text', li: 'Item', ul: 'List', ol: 'List', nav: 'Navigation', div: 'Group', label: 'Label',
  table: 'Table', tr: 'Row', td: 'Cell', th: 'Cell', svg: 'Icon', form: 'Form', video: 'Video',
};

/** `StaticText` reads as "Static text"; `a` as "Link". */
export function kindName(kind: string): string {
  if (TAGS[kind]) return TAGS[kind]!;
  const words = kind.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A page's text is the text of everything inside: "S\nsnowfox\nPanama". Keep the lines that say something. */
export function cleanLabel(label: string | undefined): string {
  const lines = (label ?? '').split(/\n+/).map(l => l.trim()).filter(Boolean);
  const long = lines.filter(l => l.length > 1);
  return (long.length ? long : lines).join(' · ');
}

/** What it is, and what to call it. Either can be empty. */
export function regionParts(r: VisibleRegion): { kind: string; name: string } {
  const generic = !r.kind || r.kind === 'element';
  const name = cleanLabel(r.label) || r.component || r.classes?.split(' ')[0] || (r.web ? '' : r.identifier) || '';
  return { kind: generic ? '' : kindName(r.kind), name };
}

/** What to call a region when there is one line for it. */
export function regionTitle(r: VisibleRegion): string {
  const { kind, name } = regionParts(r);
  return kind && name ? `${kind} · ${name}` : name || kind || 'Element';
}

/** `23, 597 · 355 × 61 pt` */
export function rectText(r: Rect): string {
  const n = (v: number) => String(Math.round(v));
  return `${n(r.x)}, ${n(r.y)} · ${n(r.width)} × ${n(r.height)} pt`;
}
