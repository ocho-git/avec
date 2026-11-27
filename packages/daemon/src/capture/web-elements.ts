/// <reference lib="dom" />
import type { Page } from 'playwright';
import type { ElementRegion } from '@avec/protocol';

/** Runs in the captured document. Never collects input values or hidden text. Component names come from `data-avec-component`, or from React's dev-build fibers when the page has them. */
export async function webElements(page: Page, height: number): Promise<ElementRegion[]> {
  return page.evaluate((height) => {
    const regions: ElementRegion[] = [], ids = new Map<Element, string>();
    const selector = (el: Element): string => {
      const parts: string[] = [];
      for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
        if (node.id) { parts.unshift('#' + CSS.escape(node.id)); break; }
        const key = ['data-avec-id', 'data-testid'].find(k => node!.hasAttribute(k));
        if (key) { parts.unshift(`[${key}="${CSS.escape(node.getAttribute(key)!)}"]`); break; }
        parts.unshift(node.localName + ':nth-child(' + (Array.from(node.parentElement?.children ?? []).indexOf(node) + 1) + ')');
      }
      return parts.join(' > ');
    };
    const reactName = (el: Element): string => {
    const key = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let fiber: any = key ? (el as unknown as Record<string, unknown>)[key] : null;
    for (let i = 0; fiber && i < 40; i++, fiber = fiber.return) {
      const t = fiber.type;
      if (!t || typeof t === 'string') continue;
      const n = t.displayName || t.name || (t.render && t.render.name) || '';
      if (/^[A-Z][A-Za-z0-9]{2,}$/.test(n) && !/(Router|Boundary|Handler|Context|Provider|Template|Segment|Fallback|Wrapper)$|^(Fragment|Suspense|Inner|Outer|Render)/.test(n)) return n;
    }
    return '';
  };
  const utility = /^(p|m|w|h|text|bg|flex|grid|gap|font|rounded|border|items|justify|min|max|space|overflow|absolute|relative|fixed|hidden|block|inline|cursor|transition|shadow|z|top|left|right|bottom|opacity|col|row|self|order|leading|tracking|truncate|sr|object|aspect|size|ring|fill|stroke|underline|uppercase|group|peer|container|sm|md|lg|xl)(-|$)/;
  const nameClasses = (el: Element): string => {
    const out: string[] = [];
    for (const raw of String(el.getAttribute('class') || '').split(/\s+/)) {
      if (!raw || /[:\[\]\/!]/.test(raw)) continue;
      const m = /^(?:[A-Za-z0-9]+_)?([A-Za-z][A-Za-z0-9-]*?)__[A-Za-z0-9_-]{4,}$/.exec(raw);
      const name: string = m?.[1] ?? raw;
      if (name.length < 3 || name.length > 40 || /\d{3,}/.test(name) || /^(css|jsx|sc|svelte)-/.test(name) || utility.test(name) || out.includes(name)) continue;
      out.push(name);
      if (out.length === 2) break;
    }
    return out.join(' ');
  };
    for (const el of Array.from(document.querySelectorAll('body *')).slice(0, 20_000)) {
      if (regions.length >= 5000) break;
      if (el.closest('nextjs-portal,[data-nextjs-toast],[data-avec-overlay],script,style,noscript,template,svg,canvas')) continue;
      const r = el.getBoundingClientRect(), style = getComputedStyle(el);
      if (r.width <= 1 || r.height <= 1 || r.bottom + scrollY <= 0 || r.top + scrollY >= height || r.right <= 0 || r.left >= innerWidth || style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) === 0) continue;
      // Include layout containers and direct text, without saving every wrapper of identical geometry.
      const semantic = el.matches('a,button,input,select,textarea,h1,h2,h3,h4,h5,h6,p,li,table,tr,td,th,section,article,nav,main,header,footer,aside,img,[role],[data-avec-id],[data-testid],[data-avec-component]');
      const text = Array.from(el.childNodes).some(n => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
      if (!semantic && !text && el.children.length < 2) continue;
      const identifier = selector(el); if (!identifier || identifier.length > 500) continue;
      let parent = el.parentElement;
      while (parent && !ids.has(parent)) parent = parent.parentElement;
      const component = el.closest('[data-avec-component]')?.getAttribute('data-avec-component') || reactName(el);
      const classes = nameClasses(el);
      const source = el.closest('[data-avec-source]')?.getAttribute('data-avec-source');
      regions.push({ identifier, ...(parent ? { parent: ids.get(parent) } : {}), kind: el.getAttribute('role') || el.localName,
        label: (el.getAttribute('aria-label') || (el.matches('input,textarea,select') ? el.getAttribute('placeholder') : (el as HTMLElement).innerText) || el.getAttribute('alt') || el.getAttribute('title') || '').trim().slice(0, 200),
        ...(component ? { component: component.slice(0, 200) } : {}), ...(classes ? { classes } : {}), ...(source ? { source: source.slice(0, 500) } : {}),
        frame: { x: Math.max(0, r.x + scrollX), y: Math.max(0, r.y + scrollY), width: Math.min(r.right, innerWidth) - Math.max(0, r.left), height: Math.min(height, r.bottom + scrollY) - Math.max(0, r.y + scrollY) } });
      ids.set(el, identifier);
    }
    return regions;
  }, height);
}
