// Runs only in the local preview proxy. Page text and selectors are untrusted context.
(() => {
  const allowed = JSON.parse(document.currentScript.dataset.parents);
  let parentOrigin, channel, mode = 'browse', replaying = false, pins = [], lastOpen, lastPath;
  const pinHost = document.createElement('div');
  pinHost.dataset.avecOverlay = '';
  const pinButtons = new Map();
  const pinRoot = pinHost.attachShadow({ mode: 'closed' });
  const send = (type, data = {}) => { if (parentOrigin && channel) parent.postMessage({ type, channel, ...data }, parentOrigin); };
  addEventListener('pointerdown', () => send('avec:active'), true);
  // Hand Space to the canvas unless the user is typing or activating a focused control.
  let panKey = false;
  addEventListener('keydown', e => {
    if (e.code !== 'Space' || !channel || e.target instanceof Element && (e.target.isContentEditable || e.target.closest('input,textarea,select,button,a,[contenteditable]'))) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (!panKey) { panKey = true; send('avec:pan-key', { held: true }); }
  }, true);
  addEventListener('keyup', e => {
    if (e.code !== 'Space' || !panKey) return;
    panKey = false; e.preventDefault(); send('avec:pan-key', { held: false });
  }, true);
  // Parent focus owns keyup after handoff; clear only the local repeat guard on blur.
  addEventListener('blur', () => { panKey = false; });
  const selector = el => {
    const parts = [];
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      if (node.id) { parts.unshift('#' + CSS.escape(node.id)); break; }
      const id = node.getAttribute('data-avec-id') || node.getAttribute('data-testid');
      if (id) { parts.unshift(`[${node.hasAttribute('data-avec-id') ? 'data-avec-id' : 'data-testid'}="${CSS.escape(id)}"]`); break; }
      let part = node.localName;
      const label = node.getAttribute('aria-label');
      if (label) part += `[aria-label="${CSS.escape(label)}"]`;
      else if (node.parentElement) part += `:nth-child(${Array.from(node.parentElement.children).indexOf(node) + 1})`;
      parts.unshift(part);
    }
    const result = parts.join(' > ');
    return result.length <= 500 ? result : '';
  };
  const reactName = el => {
    const key = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
    let fiber = key ? el[key] : null;
    for (let i = 0; fiber && i < 40; i++, fiber = fiber.return) {
      const t = fiber.type;
      if (!t || typeof t === 'string') continue;
      const n = t.displayName || t.name || (t.render && t.render.name) || '';
      if (/^[A-Z][A-Za-z0-9]{2,}$/.test(n) && !/(Router|Boundary|Handler|Context|Provider|Template|Segment|Fallback|Wrapper)$|^(Fragment|Suspense|Inner|Outer|Render)/.test(n)) return n;
    }
    return '';
  };
  const utility = /^(p|m|w|h|text|bg|flex|grid|gap|font|rounded|border|items|justify|min|max|space|overflow|absolute|relative|fixed|hidden|block|inline|cursor|transition|shadow|z|top|left|right|bottom|opacity|col|row|self|order|leading|tracking|truncate|sr|object|aspect|size|ring|fill|stroke|underline|uppercase|group|peer|container|sm|md|lg|xl)(-|$)/;
  const nameClasses = el => {
    const out = [];
    for (const raw of String(el.getAttribute('class') || '').split(/\s+/)) {
      if (!raw || /[:\[\]\/!]/.test(raw)) continue;
      const m = /^(?:[A-Za-z0-9]+_)?([A-Za-z][A-Za-z0-9-]*?)__[A-Za-z0-9_-]{4,}$/.exec(raw);
      const name = m ? m[1] : raw;
      if (name.length < 3 || name.length > 40 || /\d{3,}/.test(name) || /^(css|jsx|sc|svelte)-/.test(name) || utility.test(name) || out.includes(name)) continue;
      out.push(name);
      if (out.length === 2) break;
    }
    return out.join(' ');
  };
  const context = el => {
    const r = el.getBoundingClientRect();
    return { selector: selector(el), kind: el.getAttribute('role') || el.localName,
      label: (el.getAttribute('aria-label') || (el.matches('input,textarea') ? el.getAttribute('placeholder') : el.innerText) || el.getAttribute('alt') || el.getAttribute('title') || '').trim().slice(0, 200),
      component: (el.closest('[data-avec-component]')?.getAttribute('data-avec-component') || reactName(el)).slice(0, 200),
      classes: nameClasses(el),
      path: location.pathname + location.search + location.hash,
      viewport: { width: innerWidth, height: innerHeight }, scroll: { x: scrollX, y: scrollY },
      rect: { x: r.x, y: r.y, width: r.width, height: r.height } };
  };
  const outline = document.createElement('div');
  outline.style.cssText = 'display:none;position:fixed;pointer-events:none;border:2px solid #2997ff;background:#2997ff18;z-index:2147483647;box-sizing:border-box';
  const ready = () => { document.body.append(outline, pinHost); for (const origin of allowed) parent.postMessage({ type: 'avec:ready' }, origin); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
  addEventListener('message', async e => {
    if (e.source !== parent || !allowed.includes(e.origin) || e.data?.type !== 'avec:configure' || typeof e.data.channel !== 'string') return;
    parentOrigin = e.origin; channel = e.data.channel;
    mode = e.data.mode === 'comment' ? 'comment' : 'browse';
    pins = Array.isArray(e.data.pins) ? e.data.pins.slice(0, 500) : [];
    positionPins();
    if (mode === 'browse') outline.style.display = 'none';
    send('avec:connected', { path: location.pathname + location.search });
    if (Array.isArray(e.data.steps) && e.data.steps.length && !window.__avecStepsRun && e.data.path && new URL(e.data.path, location.href).pathname === location.pathname) {
      window.__avecStepsRun = true;
      try {
        replaying = true;
        if (e.data.ready) { const start = Date.now(); while (!document.querySelector(e.data.ready)) { if (Date.now() - start > 10000) throw Error('Page readiness element not found'); await new Promise(r => setTimeout(r, 100)); } }
        for (const step of e.data.steps.slice(0, 30)) {
          const start = Date.now(); let el;
          while (!(el = document.querySelector(step.selector))) { if (Date.now() - start > 10000) throw Error('Preview element not found: ' + step.selector); await new Promise(r => setTimeout(r, 100)); }
          if (typeof step.fill === 'string' && el.matches('input,textarea')) {
            const setter = Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set;
            setter.call(el, step.fill); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
          }
          if (step.click) el.click();
        }
      } catch (error) { send('avec:error', { message: error.message }); } finally { replaying = false; }
    }
    if (!e.data.open) lastOpen = undefined;
    if (!replaying && e.data.open && e.data.open !== lastOpen) {
      lastOpen = e.data.open;
      const pin = pins.find(p => p.id === lastOpen);
      if (pin && pin.path === location.pathname + location.search + location.hash) {
        if (pin.scroll) { requestAnimationFrame(() => scrollTo(pin.scroll.x, pin.scroll.y)); }
        else { try { if (pin.selector) document.querySelector(pin.selector)?.scrollIntoView({ block: 'center' }); } catch {} }
      }
    }
    positionPins();
  });
  document.addEventListener('pointermove', e => {
    if (mode !== 'comment' || !(e.target instanceof Element) || e.target === pinHost) return;
    if (!outline.isConnected) document.body.append(outline);
    const r = e.target.getBoundingClientRect();
    Object.assign(outline.style, { display: 'block', left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
  }, true);
  for (const type of ['pointerdown', 'mousedown', 'click', 'submit']) document.addEventListener(type, e => {
    if (mode !== 'comment' || replaying || !(e.target instanceof Element) || e.target === pinHost) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (type === 'click') { const picked = context(e.target); if (picked.selector) send('avec:pick', picked); else send('avec:error', {message:'This element needs a stable identifier. Ask your agent to add data-avec-id.'}); }
  }, true);
  function positionPins() {
    // Hydrating apps can replace body children after our script first connects.
    if (!pinHost.isConnected && document.body) document.body.append(pinHost);
    const path = location.pathname + location.search + location.hash;
    send('avec:viewport', {path,viewport:{width:innerWidth,height:innerHeight},scroll:{x:scrollX,y:scrollY}});
    if (path !== lastPath) { lastPath = path; send('avec:connected', { path }); }
    const shown = new Set();
    for (const pin of pins) {
      if (pin.path !== path || pin.viewport && (pin.viewport.width !== innerWidth || pin.viewport.height !== innerHeight)) continue;
      let el; try { el = pin.selector && document.querySelector(pin.selector); } catch {}
      const r = el?.getBoundingClientRect();
      if (r && (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth)) continue;
      shown.add(pin.id);
      const button = pinButtons.get(pin.id) || document.createElement('button');
      if (!pinButtons.has(pin.id)) { pinButtons.set(pin.id, button); pinRoot.append(button); }
      button.type = 'button'; button.textContent = '●'; button.setAttribute('aria-label', 'Open comment: ' + (pin.label || 'Page'));
      button.style.cssText = 'all:initial;position:fixed;z-index:2147483647;box-sizing:border-box;width:26px;height:26px;border-radius:50%;background:#2997ff;color:white;border:2px solid white;box-shadow:0 2px 6px #0005;text-align:center;font:14px/22px system-ui;cursor:pointer;';
      button.style.left = Math.min(innerWidth - 30, Math.max(2, r ? r.right - 13 : innerWidth - 32)) + 'px';
      button.style.top = Math.min(innerHeight - 30, Math.max(2, r ? r.top - 13 : 12 + 30 * pins.indexOf(pin))) + 'px';
      button.onclick = e => { e.preventDefault(); e.stopPropagation(); send('avec:thread', { id: pin.id }); };
    }
    for (const [id, button] of pinButtons) if (!shown.has(id)) { button.remove(); pinButtons.delete(id); }
  }
  let pendingPins = false;
  const schedulePins = () => { if (pendingPins) return; pendingPins = true; requestAnimationFrame(() => { pendingPins = false; positionPins(); }); };
  addEventListener('scroll', schedulePins, true); addEventListener('resize', schedulePins);
  // Also follows SPA navigation and layout changes without wrapping the app's history implementation.
  setInterval(() => { if (channel) positionPins(); }, 500);
  addEventListener('keydown', e => { if (e.key === 'Escape') { mode = 'browse'; outline.style.display = 'none'; send('avec:escape'); } });
})();
