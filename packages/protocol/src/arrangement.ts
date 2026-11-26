import type { MapScreen, ScreenMap } from './map.ts';

export interface ScreenSection { id: string; title: string; screens: MapScreen[] }
const pathname = (s: MapScreen) => s.states.find(t => t.web)?.web?.path.split(/[?#]/)[0];
const cleanTitle = (value: string) => value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ').replace(/\.swift$/, '').replace(/Views?$/, '').trim();
const utility = (path: string) => /^\/(admin)(\/|$)/.test(path) ? 'Admin' : /^\/email(\/|$)/.test(path) ? 'Email' : /^\/(privacy|terms|legal)(\/|$)/.test(path) ? 'Legal' : undefined;

/** One deterministic ordering shared by the canvas and navigator. Explicit map metadata always wins. */
export function screenSections(map: ScreenMap): ScreenSection[] {
  const assignment = new Map<string, {id:string; title:string; rank:number; order:number}>();
  const byId = new Map(map.screens.map(s=>[s.id,s]));
  const web = map.screens.filter(s=>pathname(s) !== undefined), native = map.screens.filter(s=>pathname(s) === undefined);
  const paths = new Map(web.map(s=>[pathname(s)!,s]));
  const primary = [...new Set(['/',...(map.navigation?.primary ?? [])])];
  const secondary = (map.navigation?.secondary ?? []).filter(p=>!primary.includes(p));
  const roots = [...primary,...secondary].filter(p=>paths.has(p));
  const owners = new Map<string,string>();
  for (const screen of web) {
    const path = pathname(screen)!;
    const parent = map.navigation?.parents?.[path] ?? web.filter(s=>screen.webTemplate && s.webTemplate===screen.webTemplate).map(s=>map.navigation?.parents?.[pathname(s)!]).find(Boolean);
    let root = roots.filter(r=>r !== '/' && (path===r || path.startsWith(r+'/'))).sort((a,b)=>b.length-a.length)[0];
    // A breadcrumb or a link from a navigation landing page supplies semantic relationships such as /u/ -> /leaderboards.
    if (!root && parent) {let current:string|undefined=parent;const seen=new Set<string>();while(current && current!=='/' && !seen.has(current)){seen.add(current);if(roots.includes(current)){root=current;break;}current=map.navigation?.parents?.[current] ?? (current.includes('/') ? current.slice(0,current.lastIndexOf('/')) : undefined);}}
    if (!root && path==='/') root='/';
    owners.set(screen.id,root ?? '');
  }
  web.forEach((screen,i)=> {
    const path=pathname(screen)!, category=utility(path), root=owners.get(screen.id)!;
    const firstSegment=path.split('/')[1] || '';
    const fallback = !map.navigation && path!=='/' ? '/'+firstSegment : '';
    const id=category ? `web:utility:${category}` : `web:${root || fallback || 'other'}`;
    const title=category ?? (root ? paths.get(root)!.title : fallback ? paths.get(fallback)?.title ?? cleanTitle(firstSegment) : 'Other pages');
    const rank=category ? 2000+['Legal','Email','Admin'].indexOf(category) : root ? roots.indexOf(root) : 1000;
    assignment.set(screen.id,{id,title,rank,order:i});
  });

  // Native flows identify entry screens and feature roots. Forward edges add children; return edges never become parents.
  let nextRank=0;
  for (const flow of map.flows) {
    const fresh=flow.steps.map(s=>byId.get(s.screen)).filter((s):s is MapScreen=>!!s && !pathname(s) && !assignment.has(s.id));
    if (!fresh.length) continue;
    const root=fresh[0]!, rank=nextRank++;
    for (const screen of fresh) if (!assignment.has(screen.id)) assignment.set(screen.id,{id:`native:${root.id}`,title:root.title,rank,order:assignment.size});
  }
  const forward=map.transitions.filter(t=>t.from!==t.to && !/(?:back|dismiss|close|cancel|terug)/i.test(t.element));
  const incoming=new Set(forward.map(t=>t.to));
  for(const screen of native) if(!assignment.has(screen.id) && !incoming.has(screen.id) && forward.some(t=>t.from===screen.id)) assignment.set(screen.id,{id:`native:${screen.id}`,title:screen.title,rank:nextRank++,order:assignment.size});
  if(!assignment.size && native.length && forward.length) {const root=native[0]!;assignment.set(root.id,{id:`native:${root.id}`,title:root.title,rank:nextRank++,order:0});}
  // Traverse from known roots, with a visited set implicit in assignment, so cycles and shared destinations are safe.
  for(let pass=0;pass<native.length;pass++) {
    let changed=false;
    for(const edge of forward) {
      const from=assignment.get(edge.from), to=byId.get(edge.to);
      if(from && to && !pathname(to) && !assignment.has(to.id)) {assignment.set(to.id,{...from,order:assignment.size});changed=true;}
    }
    if(!changed)break;
  }
  for(const screen of native) {
    if(assignment.has(screen.id))continue;
    const folder=screen.source?.split('/').slice(0,-1).at(-1);
    const sourceGroup=folder && !/^(views|screens|src|app|ios)$/i.test(folder) ? folder : screen.source?.split('/').at(-1);
    const siblings=native.filter(s=>folder && !/^(views|screens|src|app|ios)$/i.test(folder) ? s.source?.split('/').slice(0,-1).at(-1)===folder : s.source===screen.source);
    const id=sourceGroup && siblings.length>1 ? `native:source:${sourceGroup}` : `native:${screen.id}`;
    assignment.set(screen.id,{id,title:sourceGroup && siblings.length>1 ? cleanTitle(sourceGroup) : screen.title,rank:nextRank++,order:assignment.size});
  }
  const sections=new Map<string,ScreenSection & {rank:number; sequence:number}>();
  for(const screen of map.screens) {
    const inferred=assignment.get(screen.id)!;
    const id=screen.layout?.section ? `explicit:${screen.layout.section}` : inferred.id;
    const rank=screen.layout?.sectionOrder ?? inferred.rank;
    let section=sections.get(id);
    if(!section) {section={id,title:screen.layout?.section ?? inferred.title,rank,sequence:sections.size,screens:[]};sections.set(id,section);}
    else section.rank=Math.min(section.rank,rank);
    section.screens.push(screen);
  }
  for(const section of sections.values()) {
    const ordered=[...section.screens].sort((a,b)=>(a.layout?.order ?? assignment.get(a.id)!.order)-(b.layout?.order ?? assignment.get(b.id)!.order));
    // Emit known parents first, including explicit native hierarchy. Cycle-safe and stable for unrelated siblings.
    const members=new Set(ordered.map(s=>s.id)), done=new Set<string>(), visiting=new Set<string>(), result:MapScreen[]=[];
    const emit=(screen:MapScreen)=>{
      if(done.has(screen.id)||visiting.has(screen.id))return;
      visiting.add(screen.id);
      const path=pathname(screen);
      const parentId=screen.layout?.parent ?? (path ? paths.get(map.navigation?.parents?.[path] ?? path.slice(0,path.lastIndexOf('/')))?.id : undefined);
      if(parentId && members.has(parentId))emit(byId.get(parentId)!);
      visiting.delete(screen.id);done.add(screen.id);result.push(screen);
    };
    ordered.forEach(emit);section.screens=result;
  }
  return [...sections.values()].sort((a,b)=>a.rank-b.rank||a.sequence-b.sequence).map(({id,title,screens})=>({id,title,screens}));
}
