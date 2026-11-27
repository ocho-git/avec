import { FullPagePicture } from './FullPagePicture.tsx';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { WebAnchor, MapScreen, Frame } from '@avec/protocol';
import type { PlacedFrame } from '../layout/types.ts';
import type { VisibleRegion } from '../regions.ts';
import { imageUrl, pickWidth } from '../images.ts';
import { OpenOutIcon, RenewIcon, RotateDeviceIcon } from './icons.tsx';
import { WEB_DEVICES, deviceSize, matchDevice } from '../model/devices.ts';
import { PreviewImage } from './PreviewImage.tsx';
import { usePreviewWindow } from './preview-window.ts';
import { webPreviewTiles, paddedPreviewBand } from '../model/web.ts';
import type { ViewportController } from '../viewport/controller.ts';
export interface WebRuntime {
  running: boolean; configured: boolean; origin?: string; note?: string;
  scanning?: boolean;
  discovery?: {added:number;visited:number;limited:boolean;issues:string[];checkedAt:number;checks:{title:string;path:string;ok:boolean;message?:string}[]};
  routes?: { templates?:number; states?:number; catalogProblems?:string[]; pages: number; detected: number; enabled: boolean; needsExamples: {path:string;source:string;reason?:string}[]; unmapped: {path:string;source:string}[]; missingSources: {title:string;source:string}[] };
  capture?: {phase: 'updating'|'ready'|'failed';note?:string};
  snapshots?: {queued?:boolean;current:number;total:number;failures?:{title:string;path:string;message:string}[]};
}
/** A saved preview's device by its width: how a designer names the viewports. */
function vpName(width: number): string {
  return width < 600 ? 'Mobile' : width < 1100 ? 'Tablet' : 'Desktop';
}

export function WebCatalog({ runtime, retry, discover, examples, choices, chooseExample }: { runtime: WebRuntime | null; retry(): void; discover():void; examples:[string,MapScreen[]][]; choices:Record<string,string>; chooseExample(template:string,id:string):void }) {
  const routes = runtime?.routes;
  if (!routes) return null;
  const needs = (routes.catalogProblems?.length ?? 0) + (runtime.discovery?.checks.filter(c=>!c.ok).length ?? 0) + routes.needsExamples.length + routes.unmapped.length + routes.missingSources.length + new Set(runtime.snapshots?.failures?.map(f => f.path) ?? []).size;
  return <details className="web-catalog"><summary>{routes.templates ?? routes.pages} screens{needs ? ` · ${needs} need attention` : ''}{runtime.capture?.phase === 'updating' && runtime.snapshots ? ` · ${runtime.snapshots.current}/${runtime.snapshots.total} previews` : ''}</summary><div>
    <p>Browse the catalog as saved previews. Open up to 3 live pages at a time; opening another pauses the least recently used page. Paused pages reload when reopened.</p>
    <p>{routes.enabled ? 'Pages are discovered from routes, sitemaps, navigation and your project catalog.' : 'Automatic page discovery is off.'} {routes.pages} example pages are grouped by template. Each template shows one example, with its breakpoints and named states.</p>
    {!!examples.length && <><strong>Template examples</strong><p>Switch the example shown on the canvas. Examples with open comments remain visible.</p>{examples.map(([template,screens])=><label className="web-template-choice" key={template}><span>{template}</span><select aria-label={`${template} example`} value={choices[template] ?? screens[0]!.id} onChange={e=>chooseExample(template,e.target.value)}>{screens.map(s=><option key={s.id} value={s.id}>{s.title}</option>)}</select></label>)}</>}
    <button onClick={discover} disabled={!runtime.running || runtime.scanning}>{runtime.scanning ? 'Checking pages…' : routes.enabled ? 'Discover pages' : 'Check data'}</button>
    {runtime.discovery && <p>Last scan: {new Date(runtime.discovery.checkedAt).toLocaleTimeString()}. {runtime.discovery.added} pages or views added.{runtime.discovery.limited ? ' Navigation scanning is bounded; your agent can add a complete content catalog.' : ''}</p>}
    {!!runtime.discovery?.issues.length && <ul>{runtime.discovery.issues.map((issue,i)=><li key={i}>{issue}</li>)}</ul>}
    {!!routes.catalogProblems?.length && <><strong>Project catalog needs attention</strong><ul>{routes.catalogProblems.map(p=><li key={p}>{p}</li>)}</ul></>}
    <strong>Application data</strong>
    {runtime.discovery?.checks.length ? <ul>{runtime.discovery.checks.map(c=><li key={c.path}>{c.title}: {c.ok ? 'Ready' : c.message}</li>)}</ul> : <p>Not checked yet. Your agent can configure read-only checks for the pages that need backend data.</p>}
    {runtime.snapshots && <p>{runtime.snapshots.current} of {runtime.snapshots.total} preview states are ready for this version. Missing previews fill automatically in the background, with visible pages first. Older previews stay visible while updating.</p>}
    <button onClick={retry} disabled={!runtime.running || runtime.capture?.phase === 'updating'}>Capture all examples</button>
    <p>Only representative examples are captured automatically. Capture all examples also visits the alternatives, in small batches.</p>
    {!!runtime.snapshots?.failures?.length && <><strong>Pages that could not be captured</strong><ul>{runtime.snapshots.failures.map(f => <li key={f.title}>{f.title} — {f.message}<br />{f.path}</li>)}</ul><p>Ask your agent to check the URL, sample data and page setup.</p></>}
    {!!routes.needsExamples.length && <><strong>Not discovered yet</strong><p>Your agent can connect content or data for these routes, or prepare a signed-in preview. You do not need to enter URLs by hand.</p><ul>{routes.needsExamples.map(r => <li key={r.path}>{r.path}{r.reason && <><br />{r.reason}</>}</li>)}</ul></>}
    {!!routes.unmapped.length && <><strong>Pages not yet mapped</strong><ul>{routes.unmapped.map(r => <li key={r.path}>{r.path}</li>)}</ul></>}
    {!!routes.missingSources.length && <><strong>Source files moved or removed</strong><p>Ask your agent to update these pages. Existing comments are preserved.</p><ul>{routes.missingSources.map(r => <li key={r.source}>{r.title}</li>)}</ul></>}
    {runtime.capture?.phase === 'failed' && <><p role="status">{runtime.capture.note}</p><button onClick={retry} disabled={!runtime.running}>Retry snapshots</button></>}
  </div></details>;
}
export interface WebControls {
  savedOnly?: boolean;
  enableLive?(): void;
  runtime: WebRuntime | null;
  busy: boolean;
  error: string;
  mode: 'browse' | 'comment' | 'inspect';
  start(): void;
  resize(id: string, width: number, height: number): void;
  pick(placed: PlacedFrame, region: VisibleRegion): void;
  browse(): void;
  preview(screenId: string, stateId: string, appearance?: 'light' | 'dark'): void;
  interest(subjects:{screenId:string;stateId:string;appearance?:'light'|'dark'}[]):void;
  examples:[string,MapScreen[]][];
  chooseExample(template:string,id:string):void;
}
export interface WebPin extends WebAnchor { id: string; selector?: string }
export function WebFrame({ controller, placed, controls, zoom, pins, open, onThread, active, activate, pause, imageBase, devicePixels, reference, at, label }: { /** Where the live page goes when it takes its row's place (the row's top left). */ at?: { x: number; y: number } | undefined; /** Say which viewport this saved preview is, above it. */ label?: boolean; controller: ViewportController; reference?: Frame; placed: PlacedFrame; controls: WebControls; zoom: number; pins: WebPin[]; open: string | null; onThread(id: string): void; active: boolean; activate(): void; pause(): void; imageBase: string; devicePixels: number }) {
  const { frame } = placed, recipe = frame.web!;
  const browserViewport = frame.viewport ?? recipe.viewport;
  const opened = pins.find(p => p.id === open);
  const saved = opened && reference?.subject.screenId === frame.subject.screenId && reference?.subject.stateId === frame.subject.stateId && (reference.subject.appearance ?? 'light') === (frame.subject.appearance ?? 'light') ? reference : frame;
  const restoreId = useRef<string | null>(null);
  useEffect(() => {
    if (!opened) { restoreId.current = null; return; }
    if (restoreId.current === opened.id) return;
    restoreId.current = opened.id;
    controls.resize(frame.id, opened.viewport.width, opened.viewport.height);
    if (opened.mode === 'saved') pause(); else activate();
  }, [opened, controls, frame.id, pause, activate]);
  // The page's controls stand beside its group's name, above its card: they are drawn into the slot there.
  const [slot, setSlot] = useState<Element | null>(null);
  useLayoutEffect(() => { const el = placed.groupId ? document.querySelector(`[data-group-slot="${CSS.escape(placed.groupId)}"]`) : null; setSlot(prev => (prev === el ? prev : el)); });
  const iframe = useRef<HTMLIFrameElement>(null);
  const connectionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [channel] = useState(() => crypto.randomUUID());
  const [reload, setReload] = useState(0);
  const [connected, setConnected] = useState(false);
  const [note, setNote] = useState('');
  const [liveContext, setLiveContext] = useState<WebAnchor>();
  const [path, setPath] = useState(recipe.path);
  const [width, setWidth] = useState(String(browserViewport.width));
  const [height, setHeight] = useState(String(browserViewport.height));
  useEffect(() => { setWidth(String(browserViewport.width)); setHeight(String(browserViewport.height)); }, [browserViewport.width, browserViewport.height]);
  const origin = controls.runtime?.origin;
  useEffect(() => { if (active && origin && frame.subject.stateId) controls.preview(frame.subject.screenId,frame.subject.stateId,frame.subject.appearance); }, [active, origin, frame.versionId, frame.subject.screenId, frame.subject.stateId, controls.preview]);
  const interactive = zoom >= 0.35;
  const sizeMatch = matchDevice(browserViewport.width, browserViewport.height);
  const family = controls.examples.find(([,screens])=>screens.some(s=>s.id===frame.subject.screenId));
  const failed = controls.runtime?.snapshots?.failures?.find(f=>f.path===recipe.path);
  const config = JSON.stringify({ type: 'avec:configure', channel, mode: controls.mode, steps: recipe.steps, ready: recipe.ready, path: recipe.path, pins, open });
  const configure = useCallback(() => { if (origin && active) iframe.current?.contentWindow?.postMessage(JSON.parse(config), origin); }, [origin, active, config]);
  const latest = useRef({ controls, placed, pins, onThread, configure, activate });
  latest.current = { controls, placed, pins, onThread, configure, activate };
  useEffect(configure, [configure]);
  useEffect(() => {
    if (!active) return;
    const receive = (e: MessageEvent) => {
      const { controls, placed, pins, onThread, configure, activate } = latest.current;
      if (!origin || e.origin !== origin || e.source !== iframe.current?.contentWindow) return;
      if (e.data?.type === 'avec:ready') { configure(); return; }
      if (e.data?.channel !== channel) return;
      if (e.data.type === 'avec:pan-key' && typeof e.data.held === 'boolean') iframe.current?.closest('.surface')?.dispatchEvent(new CustomEvent('avec:pan-key', { detail: e.data.held }));
      if (e.data.type === 'avec:connected') { clearTimeout(connectionTimer.current); setConnected(true); if (typeof e.data.path === 'string') setPath(e.data.path); }
      if (e.data.type === 'avec:viewport') { const d = e.data; if (typeof d.path === 'string' && d.viewport && d.scroll && [d.viewport.width,d.viewport.height,d.scroll.x,d.scroll.y].every(Number.isFinite)) setLiveContext({ path:d.path,viewport:d.viewport,scroll:d.scroll,rect:{x:0,y:0,...d.viewport},mode:'live',versionId:placed.frame.versionId }); }
      if (e.data.type === 'avec:active') activate();
      if (e.data.type === 'avec:thread' && pins.some(p => p.id === e.data.id)) onThread(e.data.id);
      if (e.data.type === 'avec:error') setNote(String(e.data.message).slice(0, 300));
      if (e.data.type === 'avec:escape') controls.browse();
      if (e.data.type !== 'avec:pick' || controls.mode === 'browse') return;
      const d = e.data;
      if (typeof d.selector !== 'string' || !d.selector || d.selector.length > 500 || typeof d.path !== 'string' || !/^\/(?!\/)/.test(d.path) || d.path.length > 2048 || !d.rect || !d.viewport || !d.scroll) return;
      if (![d.rect.x, d.rect.y, d.rect.width, d.rect.height, d.viewport.width, d.viewport.height, d.scroll.x, d.scroll.y].every(Number.isFinite)) return;
      const web: WebAnchor = { mode: 'live', versionId: placed.frame.versionId, path: d.path, viewport: { width: d.viewport.width, height: d.viewport.height }, scroll: { x: d.scroll.x, y: d.scroll.y }, rect: { x: d.rect.x, y: d.rect.y, width: d.rect.width, height: d.rect.height }, label: String(d.label ?? '').slice(0, 200) };
      controls.pick(placed, { index: -1, kind: String(d.kind ?? 'element').slice(0, 50), identifier: d.selector, label: web.label, ...(typeof d.component === 'string' && d.component ? { component: d.component.slice(0, 200) } : {}), ...(typeof d.classes === 'string' && d.classes ? { classes: d.classes.slice(0, 100) } : {}), rect: web.rect, frame: web.rect, web });
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [origin, channel, active]);
  useEffect(() => {
    setConnected(false); setNote(''); setPath(recipe.path);
    if (!origin || !active) return;
    connectionTimer.current = setTimeout(() => setNote('This page has not connected. Check the web server, or reload the frame.'), 20_000);
    return () => clearTimeout(connectionTimer.current);
  }, [origin, recipe.path, reload, active]);
  useEffect(() => { if (connected) setNote(''); }, [connected]);
  const resize = (w: number, h: number) => { if (!controls.runtime?.running) return; controls.resize(frame.id, w, h); activate(); };
  const pauseSaved = () => { pause(); const vp = saved.web?.viewport ?? recipe.viewport; controls.resize(frame.id, vp.width, vp.height); };
  const applySize = () => {
    const w = Number(width), h = Number(height);
    if (Number.isInteger(w) && Number.isInteger(h) && w >= 240 && w <= 3840 && h >= 240 && h <= 3840) resize(w, h);
    else { setWidth(String(browserViewport.width)); setHeight(String(browserViewport.height)); }
  };
  return <section className="web-frame" data-compact={placed.width < 600 || undefined} data-frame-id={frame.id} data-web-context={active && liveContext ? JSON.stringify(liveContext) : undefined} data-live-web={active || undefined} data-web-preview={!active || undefined} onPointerDown={() => { if (active) activate(); }} style={{ left: active && at ? at.x : placed.x, top: active && at ? at.y : placed.y, width: active ? browserViewport.width : placed.width, height: active ? browserViewport.height : placed.height, pointerEvents: interactive ? 'auto' : 'none' }} aria-label={`${frame.title} live web frame`}>
    {label && !active && <div className="web-vp-label" aria-hidden="true">{vpName(placed.width)}</div>}
    {slot && active && interactive && createPortal(
      <div className="web-bar-controls" data-compact={placed.width < 600 || undefined} onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
        <select disabled={!controls.runtime?.running} aria-label={`${frame.title} size`} value={sizeMatch?.device.id ?? 'custom'} onChange={e => { const d = WEB_DEVICES.find(x => x.id === e.target.value); if (d) { const s = deviceSize(d, browserViewport); resize(s.width, s.height); } }}>
          {!sizeMatch && <option value="custom">{browserViewport.width} × {browserViewport.height}</option>}
          {(['Phone', 'Tablet', 'Computer'] as const).map(g => <optgroup key={g} label={g}>{WEB_DEVICES.filter(d => d.group === g).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</optgroup>)}
        </select>
        {sizeMatch?.device.turns && <button className="web-bar-icon" aria-label={`Rotate ${frame.title}`} title="Rotate" disabled={!controls.runtime?.running} onClick={() => resize(browserViewport.height, browserViewport.width)}><RotateDeviceIcon /></button>}
        <input disabled={!controls.runtime?.running} aria-label={`${frame.title} width`} type="number" min="240" max="3840" value={width} onChange={e => setWidth(e.target.value)} onBlur={applySize} onKeyDown={e => { if (e.key === 'Enter') { applySize(); e.currentTarget.blur(); } }} />
        <span className="web-bar-x">×</span><input disabled={!controls.runtime?.running} aria-label={`${frame.title} height`} type="number" min="240" max="3840" value={height} onChange={e => setHeight(e.target.value)} onBlur={applySize} onKeyDown={e => { if (e.key === 'Enter') { applySize(); e.currentTarget.blur(); } }} />
        <button aria-label={`Pause ${frame.title}`} onClick={pauseSaved}>Pause</button>
        <button className="web-bar-icon" aria-label={`Reload ${frame.title}`} title="Reload" onClick={() => setReload(n => n + 1)}><RenewIcon /></button>
        {origin && <a className="web-bar-icon" href={origin + path} target="_blank" rel="noopener noreferrer" aria-label={`Open ${frame.title} in a new tab`} title="Open in a new tab"><OpenOutIcon /></a>}
      </div>,
      slot)}
    {origin && controls.runtime?.running && active ? <iframe key={`${origin}:${reload}`} ref={iframe} name={`avec:${frame.subject.appearance ?? 'light'}`} title={`${frame.title} — ${frame.subject.stateId}`} src={origin + (opened?.path ?? recipe.path)} onLoad={configure} sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads" style={{ pointerEvents: interactive ? 'auto' : 'none' }} /> : saved.image.hash ? <SavedWebPreview controller={controller} frame={saved} placed={placed} imageBase={imageBase} devicePixels={devicePixels} controls={controls} pins={pins} opened={opened} onThread={onThread} interactive={interactive} /> : origin && controls.runtime?.running ? <div className="web-frame-preview"><div className="web-frame-preview-action"><span>{failed ? 'Preview failed' : 'Preview queued'}</span>{interactive && <><small>{failed?.message}</small><button onClick={activate}>Open live {frame.title}</button></>}</div></div> : <div className="web-frame-empty"><p>{controls.error || 'Start this project’s web server to see the live page.'}</p><button disabled={controls.busy} onClick={controls.start}>{controls.busy ? 'Starting…' : 'Start web preview'}</button></div>}
    {active && note && <div className="web-frame-notice">{note}</div>}
    {!interactive && origin && <div className="web-frame-zoom">Zoom in to interact</div>}
  </section>;
}

/** The bitmap keeps its captured width. Changing breakpoints opens a live page; a still cannot reflow. */
function SavedWebPreview({ controller, frame, placed, imageBase, devicePixels, controls, pins, opened, onThread, interactive }: { controller: ViewportController; frame: Frame; placed: PlacedFrame; imageBase: string; devicePixels: number; controls: WebControls; pins: WebPin[]; opened: WebPin | undefined; onThread(id: string): void; interactive: boolean }) {
  const viewport = frame.web?.viewport ?? frame.viewport ?? { width: frame.image.width / frame.image.scale, height: placed.height };
  const host = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [focused, setFocused] = useState(false);
  const hitRegions = useMemo(() => [...frame.regions].sort((a,b) => a.frame.width*a.frame.height-b.frame.width*b.frame.height), [frame.regions]);
  const [hover, setHover] = useState<import('@avec/protocol').ElementRegion>();
  const [overviewScroll, setOverviewScroll] = useState(0);
  const view = usePreviewWindow(host, controller, interactive);
  useEffect(() => { const timer = setTimeout(() => setOverviewScroll(scroll), 120); return () => clearTimeout(timer); }, [scroll]);
  useEffect(() => {
    if (!host.current) return;
    if (placed.fullPage) {
      host.current.scrollTo(0, 0); setScroll(0);
      if (opened) controller.fit({ x: placed.x + opened.rect.x + opened.scroll.x, y: placed.y + opened.rect.y + opened.scroll.y, width: Math.max(240, opened.rect.width), height: Math.max(160, Math.min(viewport.height, opened.rect.height)) }, { top: 100, bottom: 100, left: 40, right: 380 });
    } else if (opened) { host.current.scrollTo(opened.scroll.x, opened.scroll.y); setScroll(host.current.scrollTop); }
  }, [opened?.id, frame.image.hash, placed.fullPage]);
  useEffect(() => {
    const section = host.current?.closest<HTMLElement>('.web-frame');
    if (section) section.dataset.webContext = JSON.stringify({ path:frame.web!.path,mode:'saved',referenceFrameId:frame.referenceFrameId ?? frame.id,versionId:frame.versionId,viewport,scroll:{x:host.current?.scrollLeft ?? 0,y:scroll},rect:{x:0,y:0,...viewport} });
  }, [scroll, frame, viewport]);
  const tileHeight = 1024 / frame.image.scale;
  const tiles = interactive && view.visible ? webPreviewTiles(frame.image.height, frame.image.scale, scroll, view.top, view.bottom) : [];
  const overviewTop = Math.min(Math.floor(overviewScroll * frame.image.scale), frame.image.height - 1);
  const overviewHeight = Math.min(Math.ceil(placed.height * frame.image.scale), frame.image.height - overviewTop);
  const overviewWidth = interactive ? 160 : Math.min(320, pickWidth(devicePixels, frame.image) ?? 320);
  const overviewSrc = `${imageUrl(imageBase, frame.image.hash, overviewWidth)}&top=${overviewTop}&height=${overviewHeight}`;
  const pick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (controls.mode === 'browse' || !host.current || host.current.closest('.surface')?.getAttribute('data-space') === 'true') return;
    e.stopPropagation();
    const bounds = host.current.getBoundingClientRect(), scale = bounds.width / placed.width;
    const x = (e.clientX - bounds.left) / scale + host.current.scrollLeft, y = (e.clientY - bounds.top) / scale + host.current.scrollTop;
    const region = hitRegions.find(r => x >= r.frame.x && x <= r.frame.x+r.frame.width && y >= r.frame.y && y <= r.frame.y+r.frame.height);
    const sy = placed.fullPage ? Math.max(0, Math.min(frame.image.height / frame.image.scale - viewport.height, y - viewport.height / 2)) : host.current.scrollTop;
    const rect = region ? { ...region.frame, x: region.frame.x - host.current.scrollLeft, y: region.frame.y - sy } : { x: 0, y: 0, width: viewport.width, height: viewport.height };
    const web: WebAnchor = { path: frame.web!.path, mode: 'saved', referenceFrameId: frame.referenceFrameId ?? frame.id, versionId: frame.versionId, viewport: { ...viewport }, scroll: { x: host.current.scrollLeft, y: sy }, rect, ...(region?.label ? { label: region.label } : {}) };
    controls.pick(placed, { ...region, index: region ? frame.regions.indexOf(region) : -1, kind: region?.kind ?? 'page', ...(region?.identifier ? { identifier: region.identifier } : {}), label: region?.label ?? 'Whole page', rect: placed.fullPage ? { ...rect, y: rect.y + sy } : rect, frame: region?.frame ?? rect, web });
  };
  return <div ref={host} className="web-frame-preview" data-full-page={placed.fullPage || undefined} data-commenting={controls.mode !== 'browse' || undefined} onMouseEnter={() => setFocused(true)} onMouseLeave={() => { setFocused(false); setHover(undefined); }} onMouseMove={e => { if (controls.mode === 'browse' || !host.current) { setHover(undefined); return; } const b = host.current.getBoundingClientRect(), k = b.width / placed.width; const x = (e.clientX-b.left)/k + host.current.scrollLeft, y = (e.clientY-b.top)/k + host.current.scrollTop; setHover(hitRegions.find(r => x >= r.frame.x && x <= r.frame.x+r.frame.width && y >= r.frame.y && y <= r.frame.y+r.frame.height)); }} tabIndex={interactive ? 0 : -1} aria-label={`${frame.title} scrollable saved preview`} onPointerDown={e=>{if (!placed.fullPage || controls.mode !== 'browse') e.stopPropagation();}} onWheel={e=>{if (!placed.fullPage && !e.ctrlKey && !e.metaKey) e.stopPropagation();}} onScroll={e=>setScroll(e.currentTarget.scrollTop)} onClick={pick}>
    <div style={{ position: 'relative', width: viewport.width, height: frame.image.height / frame.image.scale }}>
      {placed.fullPage && <FullPagePicture frame={frame} host={host} controller={controller} imageBase={imageBase} devicePixels={devicePixels} detail={interactive} />}
      {!placed.fullPage && view.visible && <PreviewImage src={overviewSrc} priority={focused || opened ? 0 : 5} alt={`${frame.title} saved preview`} style={{ position:'absolute', top:overviewTop/frame.image.scale, width:viewport.width, height:overviewHeight/frame.image.scale }} />}
      {!placed.fullPage && tiles.map(i => {
        const src = imageUrl(imageBase, frame.image.hash, pickWidth(devicePixels, frame.image));
        const inView = i * tileHeight < scroll + view.bottom && (i + 1) * tileHeight > scroll + view.top;
        const priority = inView ? (focused || opened ? 0 : 2) : 15;
        const crop = paddedPreviewBand(frame.image, i * 1024, Math.min(1024, frame.image.height - i * 1024), devicePixels);
        return <PreviewImage key={i} src={`${src}${src.includes('?') ? '&' : '?'}top=${crop.top}&height=${crop.height}`} priority={priority} style={{ position:'absolute', top:crop.top/frame.image.scale, width:viewport.width, height:crop.height/frame.image.scale }} />;
      })}
      {controls.mode !== 'browse' && hover && <div className="saved-element-outline" style={{ left: hover.frame.x, top: hover.frame.y, width: hover.frame.width, height: hover.frame.height }}><span>{hover.component || hover.kind}</span></div>}
      {pins.filter(p=>p.path===frame.web?.path && p.viewport.width===viewport.width && p.viewport.height===viewport.height).map(p=>{ const y=p.rect.y+p.scroll.y; return y>=scroll-30 && y<=scroll+placed.height ? <button key={p.id} className="web-saved-pin" style={{left:Math.max(0,Math.min(viewport.width-28,p.rect.x+p.scroll.x)),top:y}} aria-label={`Open comment: ${p.label ?? 'Page'}`} onClick={e=>{e.stopPropagation();onThread(p.id);}}>●</button> : null; })}
    </div>
    {frame.webCapture?.truncated && <p className="web-capture-limit">Preview ends at 16,000 px. Open live to continue.</p>}
  </div>;
}
