import { createReadingFormatter, resolveLocale } from './i18n.mjs';
import { modelRates, sessionRate, usageRate } from './metrics.mjs';

const modelSelector = '.home-module-model .home-model-row[data-key]';
const sessionSelector = '.home-module-session .home-session-row[data-key]';

export function mount(container, initial) {
  const home = initial.native;
  const shell = home?.closest('.shell');
  if (initial.target !== 'main.home.content' || home?.id !== 'homePanel' || !shell) return {};

  const document = home.ownerDocument;
  const window = document.defaultView;
  const badges = new Map();
  let modelColumns;
  let locale;
  let formatter;
  let context = initial;
  let frame = null;
  let disposed = false;
  container.hidden = true;

  function clearBadges() {
    for (const badge of badges.values()) badge.remove();
    badges.clear();
    modelColumns?.remove();
  }

  function paint() {
    if (disposed) return;
    if (!home.isConnected || home.hidden || home.classList.contains('hidden')
      || !shell.classList.contains('home-mode') || shell.classList.contains('settings-open')
      || document.visibilityState === 'hidden') {
      clearBadges();
      return;
    }

    const retained = new Set();
    const language = resolveLocale(document.documentElement.lang,
      window.navigator.languages?.length ? window.navigator.languages : [window.navigator.language]);
    if (language !== locale) {
      locale = language;
      formatter = createReadingFormatter(locale);
    }

    function show(owner, kind, rate, parent, before = null) {
      retained.add(owner);
      let badge = badges.get(owner);
      if (!badge) {
        badge = document.createElement('span');
        badge.setAttribute('role', 'img');
        badges.set(owner, badge);
      }
      badge.dataset.tmCacheInline = kind;
      const { text, caption } = formatter.reading(kind, rate);
      if (badge.textContent !== text) badge.textContent = text;
      if (badge.title !== caption) {
        badge.title = caption;
        badge.setAttribute('aria-label', caption);
      }
      if (rate?.partial) badge.dataset.partial = '';
      else delete badge.dataset.partial;
      if (badge !== before && (badge.parentNode !== parent || badge.nextSibling !== before)) {
        parent.insertBefore(badge, before);
      }
    }

    const stats = context.stats;
    // The host can retain stale buckets while displaying a derived period as unavailable.
    const headline = shell.querySelector('#totalTokens')?.textContent?.trim();
    const period = headline && headline !== '—' && !stats?.pendingPeriods?.includes(context.period)
      ? stats?.periods?.[context.period] : null;
    const costRow = shell.querySelector(':scope > .total-panel:not(.subscription-total-panel) > .total-cost-row');
    if (costRow?.querySelector(':scope > #cost')) {
      show(costRow, 'total', usageRate(period), costRow.parentNode, costRow.nextSibling);
    }

    const modelRows = [...home.querySelectorAll(modelSelector)];
    const modelHead = home.querySelector('.home-module-model > .home-module-head');
    const modelIcon = modelHead?.querySelector(':scope > .home-module-head-end');
    if (modelIcon && modelRows.length) {
      if (!modelColumns) {
        modelColumns = document.createElement('span');
        modelColumns.dataset.tmCacheColumns = '';
        for (const key of ['usage', 'share', 'cache']) {
          const column = document.createElement('span');
          column.dataset.label = key;
          modelColumns.append(column);
        }
      }
      if (modelColumns.lang !== locale) {
        modelColumns.lang = locale;
        for (const column of modelColumns.children) {
          const label = formatter.labels[column.dataset.label];
          column.textContent = label;
          column.title = column.dataset.label === 'cache' ? formatter.labels.rate : label;
        }
      }
      if (modelColumns.nextSibling !== modelIcon) modelHead.insertBefore(modelColumns, modelIcon);
      const models = modelRates(period);
      for (const row of modelRows) {
        const share = row.querySelector(':scope > .home-list-aux');
        if (share) show(row, 'model', models.get(row.dataset.key), row, share.nextSibling);
      }
    } else {
      modelColumns?.remove();
    }

    const sessionNodes = [...home.querySelectorAll(sessionSelector)];
    const nativeSessions = window.TokenMonitorEdgeDockPresentation;
    const sessions = new Map();
    if (stats && sessionNodes.length && nativeSessions?.recentSessionRows) {
      const indexRows = rows => {
        for (const row of rows) sessions.set(row.key, sessions.has(row.key) ? null : row);
      };
      indexRows(nativeSessions.recentSessionRows(stats, sessionNodes.length, { includeRunningBeyondCap: true }));
      // Localized titles can change the order of tied rows. Match the rendered keys.
      if (sessionNodes.some(row => !sessions.has(row.dataset.key))) {
        sessions.clear();
        indexRows(nativeSessions.recentSessionRows(stats, Infinity));
      }
    }
    for (const row of sessionNodes) {
      const value = row.querySelector(':scope > .home-list-value');
      const meta = row.querySelector(':scope > .home-session-meta');
      const rate = sessionRate(sessions.get(row.dataset.key), stats, window.TokenMonitorSessionLive?.isArchivedSession);
      if (meta) {
        const meter = meta.querySelector(':scope > .home-session-context');
        show(row, meter ? 'session-context' : 'session-end', rate, meta, meter);
      } else if (value) {
        show(row, 'session-compact', rate, value);
      }
    }

    for (const [owner, badge] of badges) {
      if (retained.has(owner)) continue;
      badge.remove();
      badges.delete(owner);
    }
  }

  function schedule() {
    if (disposed || frame !== null) return;
    frame = window.requestAnimationFrame(() => {
      frame = null;
      paint();
      observer.takeRecords();
    });
  }

  // The native session timer can redraw independently of plugin updates.
  const observer = new window.MutationObserver(schedule);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  observer.observe(shell, { attributes: true, attributeFilter: ['class'] });
  observer.observe(home, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'data-key'] });
  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('languagechange', schedule);

  paint();
  observer.takeRecords();
  return {
    update(next) {
      context = next;
      paint();
      observer.takeRecords();
    },
    dispose() {
      disposed = true;
      observer.disconnect();
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('languagechange', schedule);
      if (frame !== null) window.cancelAnimationFrame(frame);
      clearBadges();
    }
  };
}

export function activate({ navigate }) {
  let reattach;

  function stopWaiting() {
    reattach?.disconnect();
    reattach = undefined;
  }

  return {
    mount(container, context) {
      stopWaiting();
      const mounted = mount(container, context);
      const home = context.native;
      const shell = home?.closest('.shell');
      return {
        ...mounted,
        dispose() {
          mounted.dispose?.();
          if (!mounted.dispose || !navigate || !shell.classList.contains('settings-open')) return;
          // In 0.109.0 a render under Settings can retire Home without remounting it
          // on close. Request Home once through the host's navigation service.
          const document = home.ownerDocument;
          reattach = new document.defaultView.MutationObserver(() => {
            if (shell.classList.contains('settings-open')) return;
            stopWaiting();
            if (home.isConnected && !home.hidden && !document.hidden
              && !home.classList.contains('hidden') && shell.classList.contains('home-mode')) navigate('home');
          });
          reattach.observe(shell, { attributes: true, attributeFilter: ['class'] });
        }
      };
    },
    dispose: stopWaiting
  };
}
