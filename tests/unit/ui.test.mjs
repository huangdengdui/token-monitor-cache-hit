import assert from 'node:assert/strict';
import test from 'node:test';
import { activate, mount } from '../../cache-overview/ui.mjs';

function createSurface() {
  const html = { lang: 'en' };
  const attributes = {};
  const badge = { dataset: {}, remove() { this.parentNode = null; }, setAttribute(key, value) { attributes[key] = value; } };
  const parent = { insertBefore(node, before) { node.parentNode = this; node.nextSibling = before; } };
  const cost = { parentNode: parent, nextSibling: null, querySelector: () => true };
  const listeners = new Map();
  const observers = new Set();
  const classes = new Set(['home-mode']);
  let frame;
  const window = {
    navigator: { languages: ['es-ES'] },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; this.targets = new Map(); }
      observe(node, options) { this.targets.set(node, options); observers.add(this); }
      takeRecords() {}
      disconnect() { this.targets.clear(); observers.delete(this); }
    },
    addEventListener(name, callback) { listeners.set(name, callback); },
    removeEventListener(name) { listeners.delete(name); },
    requestAnimationFrame(callback) { frame = callback; return 1; },
    cancelAnimationFrame() { frame = null; }
  };
  const document = {
    defaultView: window, documentElement: html, visibilityState: 'visible',
    createElement: () => badge,
    addEventListener: window.addEventListener, removeEventListener: window.removeEventListener
  };
  const shell = {
    classList: { contains: name => classes.has(name) },
    querySelector: selector => selector === '#totalTokens' ? { textContent: '10,000' } : cost
  };
  const home = {
    id: 'homePanel', ownerDocument: document, isConnected: true, closest: () => shell,
    classList: { contains: () => false }, querySelector: () => null, querySelectorAll: () => []
  };
  const context = { native: home, target: 'main.home.content', period: 'today',
    stats: { periods: { today: { totalTokens: 10000, cacheReadTokens: 1, outputTokens: 0,
      unclassifiedTokens: 0, capabilities: { tokenComponents: true } } } } };
  return { context, html, attributes, badge, listeners, observers, classes, shell,
    frame: () => frame,
    notify(node) {
      for (const observer of [...observers]) {
        if (observer.targets.has(node)) observer.callback();
      }
    }
  };
}

test('a document language change repaints the live badge and disposal cancels scheduled work', () => {
  const { context, html, attributes, badge, listeners, observers, frame, notify } = createSurface();
  const plugin = mount({}, context);
  const [observer] = observers;
  assert.deepEqual(observer.targets.get(html).attributeFilter, ['lang']);
  assert.equal(badge.textContent, 'Cache hit rate <0.1%');
  html.lang = 'pt-BR';
  notify(html);
  frame()();
  assert.equal(badge.textContent, 'Taxa de acerto do cache <0,1%');
  assert.equal(attributes['aria-label'], badge.title);
  html.lang = '';
  listeners.get('languagechange')();
  frame()();
  assert.equal(badge.textContent, 'Tasa de aciertos de caché <0,1\u00a0%');

  notify(html);
  plugin.dispose();
  assert.equal(frame(), null);
  assert.equal(observers.size, 0);
  assert.equal(listeners.size, 0);
  assert.equal(badge.parentNode, null);
});

test('closing Settings requests Home once, while disabling under Settings cancels the request', () => {
  const { context, classes, shell, observers, listeners, badge, notify } = createSurface();
  const navigation = [];
  const plugin = activate({ navigate: target => navigation.push(target) });
  let mounted = plugin.mount({}, context);
  classes.add('settings-open');
  mounted.dispose();
  assert.equal(observers.size, 1);
  classes.delete('settings-open');
  notify(shell);
  notify(shell);
  assert.deepEqual(navigation, ['home']);
  assert.equal(observers.size, 0);

  mounted = plugin.mount({}, context);
  classes.add('settings-open');
  mounted.dispose();
  assert.equal(observers.size, 1);
  plugin.dispose();
  assert.equal(observers.size, 0);
  assert.equal(listeners.size, 0);
  classes.delete('settings-open');
  notify(shell);
  assert.deepEqual(navigation, ['home']);
  assert.equal(badge.parentNode, null);
});
