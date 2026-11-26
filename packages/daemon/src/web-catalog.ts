// Discovery reads framework output and public navigation; it never evaluates project source.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ScreenMap } from '@avec/protocol';
import { discoverRoutes, excluded, routeMatches } from './routes.ts';
export interface CatalogPage { path: string; title?: string; state?: string; ready?: string; explicit?: boolean }
export interface DataCheck { path: string; contains: string; title: string }
export interface DiscoveryResult { navigation?: ScreenMap['navigation']; pages: CatalogPage[]; visited: number; limited: boolean; issues: string[]; checkedAt: number; checks: {title:string;path:string;ok:boolean;message?:string}[] }
const MAX_BYTES = 2_000_000;
const decode = (v:string) => v.replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>');
export function normalizePage(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\/(?!\/)/.test(value) || /[\\\x00-\x20\[\]{}]/.test(value) || value.length>2048) return;
  try {
    const url = new URL(value,'http://local');
    if (url.origin !== 'http://local' || /[\\\x00-\x20\[\]{}]/.test(decodeURIComponent(url.pathname))) return;
    url.searchParams.sort();
    return (url.pathname.replace(/\/$/,'') || '/')+url.search;
  } catch { return; }
}
function jsonFile(file:string): any {
  if (!existsSync(file)) return undefined;
  if (statSync(file).size>MAX_BYTES) throw Error('File exceeds 2 MB.');
  return JSON.parse(readFileSync(file,'utf8'));
}
export function localCatalog(root:string): {pages:CatalogPage[];checks:DataCheck[];problems:string[]} {
  const pages:CatalogPage[]=[], checks:DataCheck[]=[], problems:string[]=[];
  try {
    const input=jsonFile(join(root,'.avec/pages.json'));
    if (!input) return {pages,checks,problems};
    if (input.version!==1 || !Array.isArray(input.pages) || input.pages.length>5000) throw Error('Use version 1 and a pages list (up to 5,000 entries).');
    for (const [i,p] of input.pages.entries()) {
      const path=normalizePage(typeof p==='string'?p:p?.path);
      if (!path || (typeof p!=='string' && ['title','state','ready'].some(k=>p[k]!==undefined && (typeof p[k]!=='string'||p[k].length>500)))) {problems.push(`Page ${i+1} needs a concrete local path and short text labels.`);continue;}
      pages.push({path,...(typeof p==='object'?{title:p.title,state:p.state,ready:p.ready}:{}),explicit:true});
    }
    if (input.checks!==undefined && (!Array.isArray(input.checks)||input.checks.length>12)) throw Error('checks must be a list of up to 12 read-only page checks.');
    for (const c of input.checks ?? []) {
      const path=normalizePage(c?.path);
      if (!path || typeof c.contains!=='string'||!c.contains||c.contains.length>500||typeof c.title!=='string'||c.title.length>200) {problems.push('Each data check needs path, title and contains text.');continue;}
      checks.push({path,title:c.title,contains:c.contains});
    }
  } catch(e) {problems.push(`.avec/pages.json: ${e instanceof Error?e.message:'Could not read catalog.'}`);}
  return {pages,checks,problems};
}
export function builtPages(root:string,cwd=''): CatalogPage[] {
  try {
    const manifest=jsonFile(join(root,cwd,'.next/prerender-manifest.json'));
    return Object.keys(manifest?.routes ?? {}).slice(0,5000).flatMap(path=>normalizePage(path)?[{path}]:[]);
  } catch {return [];}
}
// Tokenized/action endpoints must not be visited just because a crawler found a link.
export function publicPage(path:string): boolean {
  let decoded:string;try {decoded=decodeURIComponent(path);}catch{return false;}
  return !/(?:^|\/)(?:api|admin|email|logout|signout|unsubscribe|confirm|delete)(?:\/|\?|$)|[?&](?:token|secret|key|code|signature|cursor|page)=/i.test(decoded);
}
export function pageLinks(body:string,origin:string,xml=false): string[] {
  const values=xml ? [...body.matchAll(/<loc\b[^>]*>\s*(?:<!\[CDATA\[)?([^<]+?)(?:\]\]>)?\s*<\/loc>/gi)].map(m=>m[1]!) : [...body.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)].map(m=>m[1]!);
  return values.flatMap(value=> {
    try { const url=new URL(decode(value),origin); if (!['http:','https:'].includes(url.protocol)||url.username||url.password||(!xml && url.origin!==new URL(origin).origin)) return [];
      const path=normalizePage(url.pathname+url.search);return path?[path]:[];
    } catch {return [];}
  });
}
/** Read structure only: no page scripts are executed. Paths and ordering are evidence, never instructions. */
export function navigationLinks(body:string,origin:string): {primary:string[];secondary:string[];breadcrumb:string[]} {
  const primary:string[]=[], secondary:string[]=[], breadcrumb:string[]=[];
  const headers=[...body.matchAll(/<header\b[^>]*>[\s\S]*?<\/header>/gi)].map(m=>m[0]).join('');
  const shell=body.replace(/<main\b[^>]*>[\s\S]*?<\/main>/gi,'');
  for(const match of body.matchAll(/<(nav|footer)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const links=pageLinks(match[3]!,origin).map(p=>p.split('?')[0]!).filter(publicPage);
    const target=match[1]!.toLowerCase()==='footer' ? secondary : /breadcrumb/i.test(match[2]!) ? breadcrumb : primary;
    if(target===primary && !(headers || shell).includes(match[0]))continue;
    for(const link of links)if(!target.includes(link)&&target.length<500)target.push(link);
  }
  if(!primary.length)for(const match of body.matchAll(/<header\b[^>]*>([\s\S]*?)<\/header>/gi))for(const link of pageLinks(match[1]!,origin)) {const path=link.split('?')[0]!;if(publicPage(path)&&!primary.includes(path)&&primary.length<500)primary.push(path);}
  return {primary,secondary,breadcrumb};
}
export async function discoverWebPages(root:string,map:ScreenMap,signal?:AbortSignal): Promise<DiscoveryResult> {
  const origin=map.app.web!.origin, routes=discoverRoutes(root,map.app.web?.cwd), omit=map.app.web?.exclude ?? [];
  const result:DiscoveryResult={pages:[],visited:0,limited:false,issues:[],checkedAt:Date.now(),checks:[]};
  const navigation: NonNullable<ScreenMap['navigation']>={primary:[],secondary:[],parents:{}};
  const scan=map.app.web?.discover!==false;
  const accept=(path:string)=>publicPage(path)&&!excluded(path,omit)&&routes.some(r=>routeMatches(r.path,path));
  const found=new Set<string>();
  const add=(path:string)=> {if(accept(path)&&found.size<5000) found.add(path);else if(found.size>=5000)result.limited=true;};
  const cache=new Map<string,{body:string;status:number}>();
  const read=async(path:string)=>{
    const cached=cache.get(path);if(cached)return cached;
    if(signal?.aborted)throw signal.reason;
    const controller=AbortSignal.any([AbortSignal.timeout(10_000),...(signal?[signal]:[])]);
    // Redirects are deliberately not followed: never crawl a sign-in provider or external origin.
    const response=await fetch(new URL(path,origin),{redirect:'manual',signal:controller});
    let body='';const reader=response.body?.getReader();let bytes=0;const decoder=new TextDecoder();
    if(reader) {try {while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>MAX_BYTES)throw Error('Response exceeds 2 MB.');body+=decoder.decode(part.value,{stream:true});}}finally{await reader.cancel().catch(()=>{});}}
    body+=decoder.decode();
    const value={body,status:response.status};cache.set(path,value);result.visited++;return value;
  };
  const sitemaps=scan?['/sitemap.xml']:[], seenMaps=new Set<string>();
  for(let i=0;i<sitemaps.length&&i<8;i++) {
    const path=sitemaps[i]!;if(seenMaps.has(path))continue;seenMaps.add(path);
    try {const r=await read(path);if(r.status!==200)continue;
      const links=pageLinks(r.body,origin,true);
      if(/<sitemapindex\b/i.test(r.body)) {for(const link of links)if(/\.xml$/.test(link)&&publicPage(link))sitemaps.push(link);}
      else for(const link of links)add(link);
    }catch(e){if(signal?.aborted)throw e;result.issues.push(`Could not read ${path}. Check the project server and backend.`);}
  }
  if(sitemaps.length>8)result.limited=true;
  // Prefer directory pages for every dynamic family before following other internal links.
  const seeds=['/',...routes.filter(r=>r.path.includes('[')).map(r=>r.path.split('/[')[0]||'/'),...routes.filter(r=>!r.path.includes('[')).map(r=>r.path)];
  const queue=scan?[...new Set(seeds)].filter(accept):[],seen=new Set<string>();
  const deadline=Date.now()+30_000;
  while(queue.length&&seen.size<24&&Date.now()<deadline){
    const path=queue.shift()!;if(seen.has(path))continue;seen.add(path);
    try {const r=await read(path);if(r.status!==200)continue;
      const structure=navigationLinks(r.body,new URL(path,origin).href);
      for(const kind of ['primary','secondary'] as const)for(const link of structure[kind])if(accept(link)&&!navigation[kind].includes(link)&&navigation[kind].length<500)navigation[kind].push(link);
      const parent=structure.breadcrumb.filter(link=>link!==path && link!=='/' && accept(link)).at(-1);
      if(parent)navigation.parents![path]=parent;
      // Landing-page links identify related templates; global navigation/footer links do not create parent edges.
      if(path!=='/' && [...navigation.primary,...navigation.secondary].includes(path)) {
        const main=/<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(r.body)?.[1] ?? '';
        for(const link of pageLinks(main,new URL(path,origin).href)) {
          const child=link.split('?')[0]!;
          if(child!==path && child!=='/' && accept(child) && !navigation.primary.includes(child) && !navigation.secondary.includes(child) && Object.keys(navigation.parents!).length<5000) navigation.parents![child] ??= path;
        }
      }
      for(const link of pageLinks(r.body,new URL(path,origin).href)){add(link);if(accept(link)&&!seen.has(link)&&!queue.includes(link))queue.push(link);}
    }catch(e){if(signal?.aborted)throw e;result.issues.push(`Could not read ${path}.`);}
  }
  result.limited ||= queue.length>0;
  for(const check of localCatalog(root).checks) {
    try {const r=await read(check.path);const ok=r.status===200&&r.body.includes(check.contains);result.checks.push({path:check.path,title:check.title,ok,...(!ok?{message:r.status!==200?`HTTP ${r.status}`:'Expected content is missing. Check data bindings, authentication and setup.'}:{})});}
    catch(e){if(signal?.aborted)throw e;result.checks.push({path:check.path,title:check.title,ok:false,message:'The project server did not answer.'});}
  }
  if(navigation.primary.length||navigation.secondary.length)result.navigation=navigation;
  result.pages=[...found].map(path=>({path}));
  return result;
}
