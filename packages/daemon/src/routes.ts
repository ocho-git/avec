// Filesystem discovery is additive. Agent-authored names, states, IDs and recipes always win.
import { existsSync, readdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, posix } from 'node:path';
import { createHash } from 'node:crypto';
import { representativeWebScreens, type ScreenMap, type MapScreen } from '@avec/protocol';
import { readMap } from './capture/flows.ts';
import { localCatalog, builtPages, normalizePage, publicPage, type CatalogPage } from './web-catalog.ts';
export interface WebRoute { path: string; source: string }
export function discoverRoutes(root: string, cwd = ''): WebRoute[] {
  const base = join(root, cwd);
  let pkg: any; try { pkg = JSON.parse(readFileSync(join(base, 'package.json'), 'utf8')); } catch { return []; }
  if (!pkg?.dependencies?.next && !pkg?.devDependencies?.next) return [];
  const routes = new Map<string, WebRoute>();
  for (const kind of ['app', 'pages'] as const) {
    const dir = [kind, `src/${kind}`].find(p => existsSync(join(base, p)));
    if (!dir) continue;
    const walk = (relative: string, parts: string[]) => {
      for (const e of readdirSync(join(base, relative), { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
        if (e.name.startsWith('_') || e.name.startsWith('@') || e.name === 'api' || /^\(\./.test(e.name)) continue;
        if (e.isDirectory()) { walk(`${relative}/${e.name}`, kind === 'app' && /^\(.*\)$/.test(e.name) ? parts : [...parts, e.name]); continue; }
        if (!e.isFile() || !/\.(tsx?|jsx?|mdx)$/.test(e.name) || kind === 'app' && !/^page\./.test(e.name)) continue;
        const leaf = e.name.replace(/\.(tsx?|jsx?|mdx)$/, '');
        const path = '/' + [...parts, ...(kind === 'pages' && leaf !== 'index' ? [leaf] : [])].join('/');
        if (!routes.has(path)) routes.set(path, {path, source: posix.join(cwd, relative, e.name)});
      }
    };
    walk(dir, []);
  }
  return [...routes.values()].sort((a,b) => a.path.localeCompare(b.path));
}
export const excluded = (path: string, patterns: string[]) => patterns.some(p => p.endsWith('/*') ? path.split('?')[0] === p.slice(0,-2) || path.startsWith(p.slice(0,-1)) : path.split('?')[0] === p);
export function routeMatches(pattern: string, path: string): boolean {
  if (path.split(/[?#]/)[0]!.includes('[')) return false;
  const parts = pattern.split('/').filter(Boolean), actual = path.split(/[?#]/)[0]!.split('/').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (/^\[\[\.\.\..+\]\]$/.test(part)) return true;
    if (/^\[\.\.\..+\]$/.test(part)) return actual.length > i;
    if (actual[i] === undefined || (!/^\[.+\]$/.test(part) && part !== actual[i])) return false;
  }
  return actual.length === parts.length;
}
export function routeScreen(route: WebRoute, used: Set<string>): MapScreen {
  let id = `Web${createHash('sha256').update(route.path).digest('hex').slice(0,12)}`;
  while (used.has(id)) id += '_';
  used.add(id);
  return {id, title: route.path === '/' ? 'Home' : route.path.split('/').filter(Boolean).map(p => p.replace(/-/g,' ').replace(/^./,c => c.toUpperCase())).join(' / '), source: route.source,
    states: [{id:'desktop',title:'Desktop',web:{path:route.path,viewport:{width:1280,height:800}}},{id:'mobile',title:'Mobile',web:{path:route.path,viewport:{width:390,height:844}}}]};
}
export function routeInventory(root: string, map: ScreenMap) {
  const routes = discoverRoutes(root, map.app.web?.cwd), omit = map.app.web?.exclude ?? [];
  const paths = new Set(map.screens.flatMap(s => s.states.flatMap(t => t.web ? [t.web.path.split(/[?#]/)[0]!] : [])));
  const staticPaths = new Set(routes.filter(r => !r.path.includes('[')).map(r => r.path));
  const missing = routes.filter(r => !excluded(r.path, omit) && ![...paths].some(p => !(r.path.includes('[') && staticPaths.has(p)) && routeMatches(r.path,p)));
  const representatives = representativeWebScreens(map);
  return { templates: map.screens.filter(s=>s.states.some(t=>t.web) && representatives.has(s.id)).length, pages: paths.size, states: map.screens.reduce((n,s) => n+s.states.filter(t=>t.web).length,0), detected: routes.length, enabled: map.app.web?.discover !== false,
    catalogProblems: localCatalog(root).problems,
    needsExamples: missing.filter(r => r.path.includes('[')).map(r=>({...r,reason: publicPage(r.path) ? 'Connect content or data to discover this page.' : 'Needs a signed-in preview or a dedicated test fixture.'})),
    unmapped: missing.filter(r => !r.path.includes('[')),
    missingSources: map.screens.filter(s => s.source && s.states.some(t => t.web) && !existsSync(join(root,s.source))).map(s => ({title:s.title,source:s.source!})),
  };
}
/** Called on setup and quiet-source polling. No rewrites when nothing was added. */
export function syncWebRoutes(root: string, discovered: CatalogPage[] = [], navigation?: ScreenMap['navigation']): number {
  const read = readMap(root);
  if (!read || 'problems' in read || !read.map.app.web || read.map.app.web.discover === false) return 0;
  const inventory = routeInventory(root, read.map);
  const used = new Set(read.map.screens.map(s => s.id));
  read.map.screens.push(...inventory.unmapped.map(r => routeScreen(r,used)));
  let added = inventory.unmapped.length;
  const routes = discoverRoutes(root, read.map.app.web.cwd);
  const match = (path: string) => routes.find(r=>r.path===path) ?? routes.filter(r=>routeMatches(r.path,path)).sort((a,b)=>a.path.split('[').length-b.path.split('[').length)[0];
  // Migrate existing maps by adding metadata only. Historical anchors remain exact.
  let changed = false;
  if(navigation) {
    const old=read.map.navigation;
    const parents = { ...old?.parents };
    for (const [path, parent] of Object.entries(navigation.parents ?? {})) {
      if (Object.keys(parents).length >= 5000) break;
      if (!(path in parents)) parents[path] = parent;
    }
    const merged={primary:[...new Set([...(old?.primary??[]),...navigation.primary])].slice(0,500),secondary:[...new Set([...(old?.secondary??[]),...navigation.secondary])].slice(0,500),parents};
    // Once learned, keep the existing order. Agents can edit navigation/layout to deliberately reorganize it.
    if(JSON.stringify(old)!==JSON.stringify(merged)){read.map.navigation=merged;changed=true;}
  }
  for (const screen of read.map.screens) {
    if (screen.webTemplate !== undefined) continue;
    const paths = screen.states.flatMap(s=>s.web ? [s.web.path.split('?')[0]!] : []);
    const route = paths.length ? match(paths[0]!) : undefined;
    if (route?.path.includes('[') && paths.every(p=>match(p)?.path===route.path)) {
      screen.webTemplate = route.path; changed = true;
    }
  }
  const known = new Set(read.map.screens.flatMap(s=>s.states.flatMap(t=>t.web ? [normalizePage(t.web.path)] : [])));
  const candidates = [...localCatalog(root).pages, ...builtPages(root, read.map.app.web.cwd).filter(p=>publicPage(p.path)), ...discovered];
  for (const page of candidates) {
    const path = normalizePage(page.path);
    if (!path || known.has(path) || excluded(path,read.map.app.web.exclude ?? [])) continue;
    const pathname = path.split('?')[0]!;
    const route = match(pathname);
    // Explicit agent catalogs also cover client routers. Crawled pages must belong to this application.
    if (!route && !page.explicit) continue;
    let screen = read.map.screens.find(s=>s.states.some(t=>t.web && t.web.path.split('?')[0]===pathname));
    // Automatic crawls need one representative, not every record linked from a list.
    if (!screen && !page.explicit && route?.path.includes('[') && read.map.screens.some(s=>s.webTemplate===route.path)) continue;
    const generated = routeScreen({path,source:route?.source ?? ''},used);
    if (!screen) {
      screen = {...generated, title:page.title ?? generated.title, ...(route?.path.includes('[') ? {webTemplate:route.path} : {})};
      screen.states = [];
      read.map.screens.push(screen);
    }
    const suffix = createHash('sha256').update(path).digest('hex').slice(0,10);
    for (const state of generated.states) {
      const id = `${state.id}_${suffix}`;
      if (screen.states.some(s=>s.id===id)) continue;
      screen.states.push({...state,id,title:page.state ? `${page.state} · ${state.title}` : path.includes('?') ? `${new URL(path,'http://local').searchParams.toString()} · ${state.title}` : state.title,
        web:{...state.web!, ...(page.ready ? {ready:page.ready} : {})}});
    }
    known.add(path); added++;
  }
  if (!added && !changed) return 0;
  const file = join(root,'.avec/map.json'), temp = `${file}.${process.pid}.tmp`;
  if (readFileSync(file,'utf8') !== read.text) return 0; // An agent saved a newer map during discovery.
  writeFileSync(temp, JSON.stringify(read.map,null,2)+'\n');
  renameSync(temp,file);
  return added;
}
