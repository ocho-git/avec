// Preview-only, per-document appearance. It never writes the site's stored preference.
(() => {
  const appearance = /^avec:(light|dark)$/.exec(window.name)?.[1];
  if (!appearance || window.__avecAppearance) return;
  window.__avecAppearance = appearance;
  const config = JSON.parse(document.currentScript?.dataset.theme || window.__avecThemeConfig || '{}');
  const key = config.storageKey || 'theme';
  const nativeGet = Storage.prototype.getItem, nativeSet = Storage.prototype.setItem;
  let local; try { local = window.localStorage; } catch {}
  Storage.prototype.getItem = function(k) { return this === local && k === key ? appearance : nativeGet.call(this, k); };
  Storage.prototype.setItem = function(k, v) { if (this !== local || k !== key) nativeSet.call(this, k, v); };
  const media = query => query.replace(/\(prefers-color-scheme:\s*(light|dark)\)/gi, (_, value) => value.toLowerCase() === appearance ? '(min-width: 0px)' : '(max-width: -1px)');
  const nativeMatch = window.matchMedia.bind(window);
  window.matchMedia = query => nativeMatch(media(String(query)));
  const seen = new WeakMap();
  const styles = rules => {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule) {
        const original = seen.get(rule) || rule.conditionText; seen.set(rule, original);
        const next = media(original); if (rule.media.mediaText !== next) rule.media.mediaText = next;
      }
      if (rule.cssRules) styles(rule.cssRules);
    }
  };
  const apply = () => {
    const root = document.documentElement; if (!root) return;
    const light = config.lightClass || 'theme-light', dark = config.darkClass || 'theme-dark';
    for (const [name, enabled] of [[light, appearance === 'light'], [dark, appearance === 'dark'], ['dark', appearance === 'dark'], ['light', appearance === 'light']]) {
      if (root.classList.contains(name) !== enabled) root.classList.toggle(name, enabled);
    }
    const attr = config.attribute || 'data-theme';
    if (root.getAttribute(attr) !== appearance) root.setAttribute(attr, appearance);
    if (root.style.colorScheme !== appearance) root.style.colorScheme = appearance;
    for (const sheet of document.styleSheets) { try { styles(sheet.cssRules); } catch { /* Cross-origin sheets keep their own policy. */ } }
  };
  let pending = false;
  const schedule = () => { if (pending) return; pending = true; queueMicrotask(() => { pending = false; apply(); }); };
  new MutationObserver(schedule).observe(document, { childList: true, subtree: true });
  const watchRoot = () => { if (document.documentElement) new MutationObserver(schedule).observe(document.documentElement, { attributes: true, attributeFilter: ['class','style',config.attribute || 'data-theme'] }); apply(); };
  if (document.documentElement) watchRoot(); else document.addEventListener('DOMContentLoaded', watchRoot, { once: true });
  document.addEventListener('load', schedule, true);
  document.addEventListener('DOMContentLoaded', schedule, { once: true });
})();
