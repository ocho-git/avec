// The screen map: `.avec/map.json` in the app's repo. The agent writes it; people change it by asking the agent.

export interface ScreenMap {
  version: 1;
  app: {
    name: string;
    /** Capture variants. Omit for both; use one for apps with a fixed appearance. */
    appearances?: ('light' | 'dark')[];
    /** Both runtimes may be present in one checkout. Web commands are local project configuration. */
    web?: { theme?: { storageKey?: string; lightClass?: string; darkClass?: string; attribute?: string }; origin: string; command?: string[]; build?: string[]; cwd?: string; discover?: boolean; exclude?: string[] };
    bundleId?: string;
    /** Path of the Xcode project, relative to the repo root. */
    project?: string;
    scheme?: string;
    /** What the app needs before a flow can be walked without system prompts in the way. */
    launch?: {
      /** Permissions to grant up front, as `simctl privacy` names them: `location`, `photos`, `camera`… */
      permissions?: string[];
      /**
       * Permissions to say no to, as `simctl privacy` names them, or `notifications` or `tracking`. Everything else a
       * system prompt asks for is answered yes.
       */
      deny?: string[];
      /** Where the simulator should say it is. */
      location?: { latitude: number; longitude: number };
      arguments?: string[];
    };
    /**
     * The preview host: a second app target that compiles the app's sources with Avec's host file in place of
     * the app's own entry point. Each state's preview is opened in it to take that state's still.
     */
    previewHost?: { scheme: string; bundleId: string };
    /**
     * The moment previews are rendered at, as an ISO 8601 date. The host is launched with `-avecNow <this>`,
     * and the app's one clock answers with it, so a still does not change because the time of day did.
     */
    clock?: string;
    /**
     * The device groups the app is drawn at, as the agent keeps them. Omit for every iPhone size. `iphone`: the sizes
     * by name (`IPHONE_SIZES`), all of them when `sizes` is left out. `duo`: the iPhone Duo, closed and open.
     */
    devices?: DeviceGroup[];
  };
  /** Stable navigation evidence learned during discovery. Explicit screen layout overrides it. */
  navigation?: { primary: string[]; secondary: string[]; parents?: Record<string, string> };
  screens: MapScreen[];
  transitions: MapTransition[];
  flows: MapFlow[];
}

export interface DeviceGroup { family: 'iphone' | 'duo'; sizes?: string[] }

/** A device's screen in points, its scale, and its top and bottom safe areas in portrait. */
export interface DeviceSize { name: string; width: number; height: number; scale: number; top: number; bottom: number }

/** The iPhone sizes in use, smallest first (measured in their simulators, spike 19). */
export const IPHONE_SIZES: DeviceSize[] = [
  { name: 'iPhone SE 3', width: 375, height: 667, scale: 2, top: 20, bottom: 0 },
  { name: 'iPhone 17e', width: 390, height: 844, scale: 3, top: 47, bottom: 34 },
  { name: 'iPhone 18 Pro', width: 402, height: 874, scale: 3, top: 62, bottom: 34 },
  { name: 'iPhone Air', width: 420, height: 912, scale: 3, top: 68, bottom: 34 },
  { name: 'iPhone 18 Pro Max', width: 440, height: 956, scale: 3, top: 62, bottom: 34 },
];

/** The iPhone Duo's two postures, as sizes of every state, taken in its own simulator. */
export const DUO_SIZES = ['iPhone Duo, closed', 'iPhone Duo, open'] as const;

/** Every size by name, in the order they are shown: smallest iPhone first, the Duo last. */
export const SIZE_ORDER: string[] = [...IPHONE_SIZES.map((s) => s.name), ...DUO_SIZES];

/** The iPhone sizes the map asks for: every one when it names none. */
export function mapSizes(map: ScreenMap): DeviceSize[] {
  if (!map.app.devices) return IPHONE_SIZES;
  const names = map.app.devices.find((g) => g.family === 'iphone');
  if (!names) return [];
  return names.sizes ? IPHONE_SIZES.filter((s) => names.sizes!.includes(s.name)) : IPHONE_SIZES;
}

/** The size a picture shows, by name: its own when drawn at another size, else the one its points match. */
export function sizeOf(frame: { subject: { size?: string }; viewport?: { width: number; height: number }; image: { width: number; height: number; scale: number } }): string | undefined {
  if (frame.subject.size) return frame.subject.size;
  const width = frame.viewport?.width ?? frame.image.width / frame.image.scale, height = frame.viewport?.height ?? frame.image.height / frame.image.scale;
  return IPHONE_SIZES.find((s) => Math.abs(s.width - width) < 1 && Math.abs(s.height - height) < 1)?.name;
}

export interface MapScreen {
  /** Optional agent-authored organization, for native and web screens alike. Parent is a screen ID. */
  layout?: { section?: string; sectionOrder?: number; order?: number; parent?: string };
  id: string;
  title: string;
  /** Dynamic route shared by examples. false keeps a deliberately distinct screen separate. */
  webTemplate?: string | false;
  /** Source file, relative to the repo root. */
  source?: string;
  states: MapState[];
}

export interface MapState {
  id: string;
  title: string;
  web?: { path: string; viewport: { width: number; height: number }; ready?: string; timeoutMs?: number; steps?: { selector: string; click?: boolean; fill?: string }[] };
  /** The `#Preview` that renders this state. `file` is Swift's `#fileID`: module and file name with no folders, e.g. `Zwaailicht/NearbySheet.swift`. */
  preview?: { file: string; name: string };
}

export interface MapTransition {
  from: string;
  /** Element identifier. A trailing `*` matches any identifier with that prefix. */
  element: string;
  to: string;
}

export interface MapFlow {
  id: string;
  title: string;
  steps: MapFlowStep[];
}

export interface MapFlowStep {
  screen: string;
  state?: string;
  /** Identifier to tap to arrive here from the step before. Absent on the first step. */
  tap?: string;
  /** Text to type after the tap, for a step that is reached by filling a field. */
  type?: string;
}

/** True when `identifier` is matched by `pattern` (exact, or a prefix when the pattern ends in `*`). */
export function matchesElement(pattern: string, identifier: string): boolean {
  return pattern.endsWith('*') ? identifier.startsWith(pattern.slice(0, -1)) : pattern === identifier;
}

/**
 * Checks a parsed `.avec/map.json`. Returns the problems found, in plain words the agent can act on.
 * An empty list means the map is usable.
 */
/** A relative path that stays in the checkout: no leading slash or `~`, no `..`, no backslash. */
const inside = (v: string) => !v.startsWith('/') && !v.startsWith('~') && !v.includes('\\') && !v.includes('\0') && !v.split('/').includes('..');

/**
 * What a guarded build checks in the map it reads from Avec's copy (runs.ts): every path it names stays in the checkout,
 * and a command's program is one inside it by a relative path or an installed one by full path. Not part of
 * `validateMap`, so maps that work today keep working on projects nobody else's words reached.
 */
export function mapPathProblems(map: ScreenMap): string[] {
  const problems: string[] = [];
  const app = map.app ?? {};
  if (app.project !== undefined && (typeof app.project !== 'string' || !app.project || !inside(app.project))) problems.push('"app.project" must be a path inside the checkout, relative to its root.');
  for (const key of ['scheme', 'bundleId'] as const) if (app[key] !== undefined && (typeof app[key] !== 'string' || /[\0\n\r]/.test(app[key]!))) problems.push(`"app.${key}" must be a name.`);
  for (const key of ['command', 'build'] as const) {
    const first = app.web?.[key]?.[0];
    if (typeof first === 'string' && first.includes('/') && (first.startsWith('/') ? first.split('/').includes('..') : !inside(first))) problems.push(`"app.web.${key}" must run a program inside the checkout, by a relative path, or an installed one by its full path.`);
  }
  if (app.web?.cwd !== undefined && !inside(app.web.cwd)) problems.push('"app.web.cwd" must stay inside the checkout.');
  for (const screen of map.screens ?? []) if (screen.source !== undefined && (typeof screen.source !== 'string' || !inside(screen.source))) problems.push(`The source of "${String(screen.id)}" must be a path inside the checkout.`);
  return problems;
}

export function validateMap(input: unknown): string[] {
  const problems: string[] = [];
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

  if (!isObject(input)) return ['The map must be a JSON object.'];
  if (input.version !== 1) problems.push('"version" must be 1.');
  if (!isObject(input.app) || !isText(input.app.name)) problems.push('"app.name" is missing.');
  for (const key of ['screens', 'transitions', 'flows'] as const) {
    if (!Array.isArray(input[key])) problems.push(`"${key}" must be a list.`);
  }
  if (problems.length) return problems;

  const map = input as unknown as ScreenMap;
  if (map.app.appearances !== undefined && (!Array.isArray(map.app.appearances) || !map.app.appearances.length || map.app.appearances.length > 2 || new Set(map.app.appearances).size !== map.app.appearances.length || map.app.appearances.some(a => a !== 'light' && a !== 'dark'))) problems.push('app.appearances must contain light, dark, or both.');
  if (map.app.devices !== undefined) {
    const groups = map.app.devices, names = new Set(IPHONE_SIZES.map((s) => s.name));
    if (!Array.isArray(groups) || groups.some((g) => !isObject(g) || (g.family !== 'iphone' && g.family !== 'duo')) || new Set(groups.map((g) => g.family)).size !== groups.length) problems.push('app.devices lists device groups once each: "iphone", "duo".');
    else for (const g of groups) {
      if (g.sizes === undefined) continue;
      if (g.family !== 'iphone') problems.push(`app.devices: the ${g.family} group has no sizes to choose.`);
      else if (!Array.isArray(g.sizes) || !g.sizes.length || g.sizes.some((n) => typeof n !== 'string' || !names.has(n))) problems.push(`app.devices: iPhone sizes are named from ${[...names].join(', ')}.`);
    }
  }
  if (map.app.web !== undefined) {
    const web = map.app.web;
    if (!isObject(web)) return [...problems, '"app.web" must be an object.'];
    try {
      const url = new URL(web.origin);
      if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();
    } catch { problems.push('"app.web.origin" must be a local HTTP origin, such as http://127.0.0.1:3000.'); }
    if (web.theme !== undefined && (!isObject(web.theme) || Object.entries(web.theme).some(([k,v]) => !['storageKey','lightClass','darkClass','attribute'].includes(k) || typeof v !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(v)))) problems.push('app.web.theme needs simple storageKey, lightClass, darkClass or attribute names.');
    for (const key of ['command', 'build'] as const) if (web[key] !== undefined && (!Array.isArray(web[key]) || !web[key]!.length || web[key]!.some(v => typeof v !== 'string' || !v || v.includes('\0')))) problems.push(`"app.web.${key}" must be a nonempty list of command arguments.`);
    if (web.cwd !== undefined && (typeof web.cwd !== 'string' || web.cwd.startsWith('/') || web.cwd.split(/[\\/]/).includes('..'))) problems.push('"app.web.cwd" must stay inside the checkout.');
    if (web.discover !== undefined && typeof web.discover !== 'boolean') problems.push('"app.web.discover" must be true or false.');
    if (web.exclude !== undefined && (!Array.isArray(web.exclude) || web.exclude.some(p => typeof p !== 'string' || !/^\/(?!\/)/.test(p) || /[\\\x00-\x20]/.test(p) || p.length > 2048))) problems.push('"app.web.exclude" must list route paths (use /section/* for a subtree).');
  }
  if (map.navigation !== undefined) {
    const n=map.navigation, path=(v:unknown)=>typeof v==='string' && /^\/(?!\/)/.test(v) && v.length<=2048 && !/[\\\x00-\x20]/.test(v);
    if (!isObject(n) || ![n.primary,n.secondary].every(a=>Array.isArray(a)&&a.length<=500&&a.every(path)) || n.parents!==undefined && (!isObject(n.parents)||Object.keys(n.parents).length>5000||Object.entries(n.parents).some(([a,b])=>!path(a)||!path(b)))) problems.push('navigation needs bounded local primary, secondary and parent paths.');
  }
  const screens = new Map<string, Set<string>>();
  for (const [i, screen] of map.screens.entries()) {
    if (!isObject(screen) || !isText(screen.id) || !isText(screen.title)) {
      problems.push(`Screen ${i + 1} needs an "id" and a "title".`);
      continue;
    }
    if (screens.has(screen.id)) problems.push(`Screen id "${screen.id}" is used twice.`);
    if (screen.webTemplate !== undefined && screen.webTemplate !== false && (typeof screen.webTemplate !== 'string' || !/^\/(?!\/)/.test(screen.webTemplate) || screen.webTemplate.length > 2048)) problems.push(`Screen "${screen.id}" has an invalid webTemplate.`);
    if (screen.layout !== undefined) {
      const l=screen.layout;
      if (!isObject(l) || (['section','parent'] as const).some(k=>l[k]!==undefined && (typeof l[k]!=='string'||!l[k]||l[k].length>200)) || (['order','sectionOrder'] as const).some(k=>l[k]!==undefined && (typeof l[k]!=='number'||!Number.isFinite(l[k])||Math.abs(l[k])>1_000_000))) problems.push(`Screen "${screen.id}" has an invalid layout.`);
    }
    const states = new Set<string>();
    if (!Array.isArray(screen.states) || screen.states.length === 0) {
      problems.push(`Screen "${screen.id}" needs at least one state.`);
    } else {
      for (const state of screen.states) {
        if (!isObject(state) || !isText(state.id) || !isText(state.title)) {
          problems.push(`A state of screen "${screen.id}" needs an "id" and a "title".`);
          continue;
        }
        if (states.has(state.id)) problems.push(`State "${state.id}" of screen "${screen.id}" is used twice.`);
        states.add(state.id);
        if (state.web !== undefined) {
          const w = state.web;
          if (!isObject(w) || typeof w.path !== 'string' || !/^\/(?!\/)/.test(w.path) || /[\\\r\n]/.test(w.path) || w.path.length > 2048 || !isObject(w.viewport) || ![w.viewport.width, w.viewport.height].every(n => typeof n === 'number' && Number.isInteger(n) && n >= 240 && n <= 3840)) problems.push(`Web state "${screen.id}/${state.id}" needs a local route and a viewport between 240 and 3840 pixels.`);
          if (!map.app.web) problems.push('Web states need "app.web" configuration.');
          if (isObject(w) && w.ready !== undefined && (typeof w.ready !== 'string' || w.ready.length > 500)) problems.push('Web readiness must be a CSS selector.');
          if (isObject(w) && w.timeoutMs !== undefined && (typeof w.timeoutMs !== 'number' || !Number.isInteger(w.timeoutMs) || w.timeoutMs < 1000 || w.timeoutMs > 120000)) problems.push('Web capture timeout must be between 1000 and 120000 milliseconds.');
          if (isObject(w) && w.steps !== undefined && (!Array.isArray(w.steps) || w.steps.length > 30 || w.steps.some(s => !isObject(s) || typeof s.selector !== 'string' || !s.selector || s.selector.length > 500 || (s.click !== undefined && typeof s.click !== 'boolean') || (s.fill !== undefined && (typeof s.fill !== 'string' || s.fill.length > 10000))))) problems.push('Web steps need selectors and optional click/fill actions (at most 30).');
        }
        if (state.preview !== undefined && (!isObject(state.preview) || !isText(state.preview.file) || !isText(state.preview.name))) {
          problems.push(`The preview of "${screen.id}/${state.id}" needs a "file" and a "name".`);
        }
      }
    }
    screens.set(screen.id, states);
  }

  for (const screen of map.screens) if (screen.layout?.parent && !screens.has(screen.layout.parent)) problems.push(`Screen "${screen.id}" names an unknown layout parent.`);

  for (const t of map.transitions) {
    if (!isObject(t) || !isText(t.from) || !isText(t.element) || !isText(t.to)) {
      problems.push('Every transition needs "from", "element" and "to".');
      continue;
    }
    if (!screens.has(t.from)) problems.push(`A transition starts at "${t.from}", which is not a screen.`);
    if (!screens.has(t.to)) problems.push(`A transition leads to "${t.to}", which is not a screen.`);
  }

  const flows = new Set<string>();
  for (const flow of map.flows) {
    if (!isObject(flow) || !isText(flow.id) || !isText(flow.title) || !Array.isArray(flow.steps) || flow.steps.length === 0) {
      problems.push('Every flow needs an "id", a "title" and at least one step.');
      continue;
    }
    if (flows.has(flow.id)) problems.push(`Flow id "${flow.id}" is used twice.`);
    flows.add(flow.id);
    for (const [i, step] of flow.steps.entries()) {
      if (!isObject(step) || !isText(step.screen)) {
        problems.push(`Step ${i + 1} of flow "${flow.id}" needs a "screen".`);
        continue;
      }
      const states = screens.get(step.screen);
      if (!states) problems.push(`Step ${i + 1} of flow "${flow.id}" names "${step.screen}", which is not a screen.`);
      else if (step.state !== undefined && !states.has(step.state)) {
        problems.push(`Step ${i + 1} of flow "${flow.id}" names state "${step.state}", which "${step.screen}" does not have.`);
      }
      if (i === 0 && step.tap !== undefined) problems.push(`The first step of flow "${flow.id}" cannot have a "tap".`);
      if (i > 0 && !isText(step.tap)) problems.push(`Step ${i + 1} of flow "${flow.id}" needs the "tap" that leads to it.`);
    }
  }
  // Every preview state is drawn at every size, in each appearance, after each change: bounded, so a redraw ends.
  if (!problems.length) {
    const previews = map.screens.reduce((n, screen) => n + (Array.isArray(screen.states) ? screen.states.filter((state) => isObject(state) && state.preview).length : 0), 0);
    const pictures = previews * (mapSizes(map).length + (map.app.devices?.some((g) => g.family === 'duo') ? DUO_SIZES.length : 0)) * captureAppearances(map).length;
    if (pictures > MAX_PICTURES) problems.push(`The map asks for ${pictures} pictures per change (${previews} states with a preview, every size, light and dark). At most ${MAX_PICTURES}: list fewer sizes in app.devices, or fewer states.`);
  }
  return problems;
}

/** The most pictures one change may ask for: states with a preview × sizes × appearances. */
export const MAX_PICTURES = 1500;

export const captureAppearances = (map: ScreenMap): ('light' | 'dark')[] => map.app.appearances ?? ['light', 'dark'];
