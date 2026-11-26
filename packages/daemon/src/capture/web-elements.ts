/// <reference lib="dom" />
import type { Page } from 'playwright';
import type { ElementRegion } from '@avec/protocol';

/** Runs in the captured document. Never collects input values, hidden text or framework internals. */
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
      const component = el.closest('[data-avec-component]')?.getAttribute('data-avec-component');
      const source = el.closest('[data-avec-source]')?.getAttribute('data-avec-source');
      regions.push({ identifier, ...(parent ? { parent: ids.get(parent) } : {}), kind: el.getAttribute('role') || el.localName,
        label: (el.getAttribute('aria-label') || (el.matches('input,textarea,select') ? el.getAttribute('placeholder') : (el as HTMLElement).innerText) || el.getAttribute('alt') || '').trim().slice(0, 200),
        ...(component ? { component: component.slice(0, 200) } : {}), ...(source ? { source: source.slice(0, 500) } : {}),
        frame: { x: Math.max(0, r.x + scrollX), y: Math.max(0, r.y + scrollY), width: Math.min(r.right, innerWidth) - Math.max(0, r.left), height: Math.min(height, r.bottom + scrollY) - Math.max(0, r.y + scrollY) } });
      ids.set(el, identifier);
    }
    return regions;
  }, height);
}
