'use strict';

const assert = require('node:assert/strict');

function withRemoteSession(stats, { active = false } = {}) {
  const stressStats = structuredClone(stats);
  for (const period of Object.values(stressStats.periods)) {
    period.sessions['claude:remote'] = {
      ...period.sessions['codex:quiet'],
      client: 'claude', sessionId: 'remote', title: 'Review remote data',
      sourceDevice: { deviceId: 'remote', name: 'Estación de trabajo remota del laboratorio', deviceKind: 'workstation' },
      promptCache: { observedAt: '2026-12-17T15:40:30Z', ttlSeconds: 3600 },
      turnEnded: true,
      ...(active ? {
        inputTokens: 3211, cacheReadTokens: 6789,
        lastUsedAt: '2026-12-17T15:57:30Z', startedAt: '2026-12-17T15:56:30Z',
        contextTokens: 128000, contextWindow: 128000, turnEnded: false
      } : {})
    };
  }
  return stressStats;
}

const remoteRow = '.home-session-row[data-key="claude:remote"]';
const stressMetrics = `(() => {
  const row = document.querySelector(${JSON.stringify(remoteRow)});
  function measure(selector, directText = false) {
    const node = row.querySelector(selector);
    if (!node) return null;
    const text = directText ? [...node.childNodes].find(child => child.nodeType === Node.TEXT_NODE) : node;
    const range = document.createRange();
    range.selectNodeContents(text);
    const box = node.matches('.home-session-context-meter') ? node.getBoundingClientRect() : range.getBoundingClientRect();
    let left = Math.max(0, box.left);
    let right = Math.min(innerWidth, box.right);
    for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
      if (getComputedStyle(ancestor).overflowX === 'visible') continue;
      const clip = ancestor.getBoundingClientRect();
      left = Math.max(left, clip.left);
      right = Math.min(right, clip.right);
    }
    return { text: text.textContent, raw: box.width, shown: Math.max(0, right - left), left, right };
  }
  const native = Object.fromEntries(Object.entries({
    title: '.home-list-name', usage: '.home-list-value', device: '.session-source-device-name',
    details: '.session-compact-description', countdown: '.home-session-cache', age: '.home-session-ago',
    meter: '.home-session-context-meter', contextPercent: '.home-session-context-value',
  }).map(([key, selector]) => [key, measure(selector, key === 'usage')]));
  return { native, rate: measure('[data-tm-cache-inline]'), compact: row.classList.contains('is-compact'), activity: row.querySelector('.home-session-state')?.dataset.state };
})()`;

function assertNativeWidths(before, after) {
  assert.match(after.rate.text, /Caché/);
  assert.ok(after.rate.shown >= after.rate.raw - 1, 'The rate is fully visible');
  for (const [key, baseline] of Object.entries(before.native)) {
    assert.equal(after.native[key]?.text, baseline?.text, key + ' text');
    if (baseline) assert.ok(after.native[key].shown + 1 >= baseline.shown,
      key + ' lost visible width: ' + baseline.shown + ' → ' + after.native[key].shown);
  }
}

module.exports = { remoteRow, stressMetrics, withRemoteSession, assertNativeWidths };
