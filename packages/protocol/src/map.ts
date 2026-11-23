// The screen map: `.avec/map.json` in the app's repo. The agent writes it; people change it by asking the agent.

export interface ScreenMap {
  version: 1;
  app: {
    name: string;
    bundleId?: string;
    /** Path of the Xcode project, relative to the repo root. */
    project?: string;
    scheme?: string;
    /** What the app needs before a flow can be walked without system prompts in the way. */
    launch?: {
      /** Permissions to grant up front, as `simctl privacy` names them: `location`, `photos`, `camera`… */
      permissions?: string[];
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
  };
  screens: MapScreen[];
  transitions: MapTransition[];
  flows: MapFlow[];
}

export interface MapScreen {
  id: string;
  title: string;
  /** Source file, relative to the repo root. */
  source?: string;
  states: MapState[];
}

export interface MapState {
  id: string;
  title: string;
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
  const screens = new Map<string, Set<string>>();
  for (const [i, screen] of map.screens.entries()) {
    if (!isObject(screen) || !isText(screen.id) || !isText(screen.title)) {
      problems.push(`Screen ${i + 1} needs an "id" and a "title".`);
      continue;
    }
    if (screens.has(screen.id)) problems.push(`Screen id "${screen.id}" is used twice.`);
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
        if (state.preview !== undefined && (!isObject(state.preview) || !isText(state.preview.file) || !isText(state.preview.name))) {
          problems.push(`The preview of "${screen.id}/${state.id}" needs a "file" and a "name".`);
        }
      }
    }
    screens.set(screen.id, states);
  }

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
  return problems;
}
