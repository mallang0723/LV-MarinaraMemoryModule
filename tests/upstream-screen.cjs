// Minimal in-process DOM for imported interaction tests. Render and event handlers are the production screen's.
const vm = require('node:vm');
class Element {
  constructor() {
    this.dataset = {}; this.style = { removeProperty() {} }; this.listeners = {};
    this.classList = { toggle() {}, add() {}, remove() {} }; this.scrollTop = 0; this.offsetParent = null;
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  setAttribute(k, v) { this[k] = v; }
  remove() {}
  append() {}
  focus() {}
  closest(selector) { return selector === 'button' ? this : null; }
  click() {
    const event = { target: this, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} };
    for (const fn of this.listeners.click || []) fn(event);
    this.onclick?.(event);
  }
  get textContent() { return this.text ?? String(this.innerHTML || '').replace(/<[^>]*>/g, ''); }
  set textContent(value) { this.text = value; }
  querySelectorAll() { return []; }
}
class Shadow extends Element {
  constructor(host) { super(); this.host = host; this.nodes = new Map(); }
  querySelector(selector) {
    if (selector.startsWith('#')) {
      if (!this.nodes.has(selector)) this.nodes.set(selector, new Element());
      return this.nodes.get(selector);
    }
    if (!selector.startsWith('[data-')) return null;
    const attrs = [...selector.matchAll(/\[([^=]+)="([^"]*)"\]/g)];
    const html = this.innerHTML + [...this.nodes.values()].map(n => n.innerHTML || '').join('');
    const tag = [...html.matchAll(/<button\b[^>]*>/g)].find(([s]) => attrs.every(([, k, v]) => s.includes(`${k}="${v}"`)));
    if (!tag) return null;
    const button = new Element();
    for (const [, k, v] of tag[0].matchAll(/data-([\w-]+)="([^"]*)"/g)) button.dataset[k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
    button.addEventListener('click', e => { for (const fn of this.listeners.click || []) fn(e); });
    return button;
  }
  get textContent() { return [...this.nodes.values()].map(n => n.textContent).join('\n'); }
}
module.exports = function screen() {
  const elements = new Map();
  const document = {
    createElement() { const e = new Element(); e.attachShadow = () => (e.shadowRoot = new Shadow(e)); return e; },
    getElementById: id => elements.get(id) || null,
    querySelector: selector => elements.get(selector.slice(1)) || null,
    body: { append: e => elements.set(e.id, e) }, head: { append: e => elements.set(e.id, e) },
    addEventListener() {}, removeEventListener() {},
  };
  const stored = new Map();
  const window = { document, localStorage: { getItem: k => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v), removeItem: k => stored.delete(k) }, matchMedia: () => ({ matches: false }), dispatchEvent() {} };
  const context = { window, document, localStorage: window.localStorage, addEventListener() {}, CustomEvent: class {}, setTimeout, clearTimeout, innerWidth: 1024, innerHeight: 768, console };
  window.mount = () => {
    const source = require('./upstream-ui.cjs')().replace('export function mountMemory', 'function mountMemory');
    vm.runInNewContext(source, context);
    return context.mountMemory(window.marinara, { fetch: (...args) => window.fetch(...args), activeChatId: () => stored.get('marinara-active-chat-id'), mountHost: e => document.body.append(e), css: '', syncGlossary() {}, selectionParts: () => [] });
  };
  return window;
};
