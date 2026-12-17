'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { FixtureError, failureSummary } = require('./diagnostics.cjs');
const fixtureStats = require('./synthetic.cjs');
const { remoteRow, stressMetrics, withRemoteSession, assertNativeWidths } = require('./session-layout.cjs');
const chromePath = process.argv[3];
const evidence = path.resolve(__dirname, '../../dist/evidence');
const packagePath = path.resolve(__dirname, '../../dist/cache-overview-1.0.0.tmplugin');
const fromPackage = process.argv.includes('--package');
const compatMoveBefore = process.argv.includes('--compat-move-before');

function setupFixture(root) {
  const { extractTree, load } = require('./installed-host.cjs');
  assert.equal(load('package.json').version, '0.109.0');
  extractTree('src', root);
  const renderer = path.join(root, 'src/electron/renderer');
  const { packageDirectory, parsePackage, unpackPackage } = load('src/electron/plugins/package.js');
  const source = path.resolve(__dirname, '../../cache-overview');
  const pkg = fromPackage ? parsePackage(fs.readFileSync(packagePath)) : packageDirectory(source);
  if (fromPackage) unpackPackage(pkg, path.join(renderer, 'plugin'));
  else fs.cpSync(source, path.join(renderer, 'plugin'), { recursive: true });
  for (const file of ['preview.js', 'preview-host.js']) fs.copyFileSync(path.join(__dirname, file), path.join(renderer, file));
  const { projectModelAliasStats } = load('src/electron/modelAliasPresentation.js');
  const stats = fixtureStats(raw => projectModelAliasStats(raw, { 'openai/gpt-6.2-sol': 'gpt-6.2-sol' }, { grouping: 'off' }));
  const stressStats = withRemoteSession(stats);
  const activeStressStats = withRemoteSession(stats, { active: true });
  const manifest = pkg.manifest;
  fs.writeFileSync(path.join(renderer, 'fixture-input.js'),
    'window.fixtureInput = ' + JSON.stringify(stats) + '; window.fixtureStressInput = ' + JSON.stringify(stressStats)
      + '; window.fixtureActiveStressInput = ' + JSON.stringify(activeStressStats)
      + '; window.fixtureManifest = ' + JSON.stringify(manifest));
  const entry = path.join(renderer, 'index.html');
  const html = fs.readFileSync(entry, 'utf8');
  fs.writeFileSync(entry, html
    .replace('<head>', '<head><script src="fixture-input.js"></script><script src="preview.js"></script>')
    .replace('</body>', '<script src="preview-host.js"></script></body>'));
  return pathToFileURL(entry).href;
}

async function main() {
  if (!chromePath) throw new FixtureError('Pass a Chrome for Testing executable after the host path');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-cache-preview-'));
  const entry = setupFixture(path.join(sandbox, 'app'));
  const profile = path.join(sandbox, 'profile');
  fs.mkdirSync(evidence, { recursive: true });
  const chrome = spawn(chromePath, [
    '--headless', '--remote-debugging-pipe', `--user-data-dir=${profile}`,
    '--allow-file-access-from-files', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--disable-extensions', '--host-resolver-rules=MAP * ~NOTFOUND', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  const exited = once(chrome, 'exit').catch(() => []);
  let stderrBytes = 0;
  chrome.stderr.on('data', chunk => { stderrBytes += chunk.length; });
  chrome.stdio[3].on('error', () => {});
  const requests = new Map();
  let externalRequests = 0;
  let rendererErrors = 0;
  let protocolErrors = 0;
  let nextId = 0;
  let buffer = '';
  let sessionId;

  chrome.stdio[4].setEncoding('utf8');
  chrome.stdio[4].on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) >= 0) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let message;
      try { message = JSON.parse(frame); }
      catch { protocolErrors++; continue; }
      if (!message || typeof message !== 'object') { protocolErrors++; continue; }
      if (message.method === 'Network.requestWillBeSent' && /^https?:/.test(message.params.request.url)) externalRequests++;
      if (message.method === 'Runtime.exceptionThrown') rendererErrors++;
      if (requests.has(message.id)) requests.get(message.id)(message);
    }
  });

  function send(method, params = {}, session = sessionId) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        requests.delete(id);
        reject(new FixtureError(`Chromium command timed out: ${method}`));
      }, 7000);
      requests.set(id, message => {
        clearTimeout(timer);
        requests.delete(id);
        if (message.error) reject(new FixtureError(`Chromium rejected command: ${method}`));
        else resolve(message.result);
      });
      chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }) + '\0');
    });
  }

  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new FixtureError('Chromium renderer evaluation failed');
    return result.result.value;
  }

  async function waitFor(expression) {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await evaluate(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('Preview condition did not pass');
  }

  async function screenshot(name) {
    const capture = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(evidence, (fromPackage ? 'package-' : 'source-') + name), Buffer.from(capture.data, 'base64'));
  }

  try {
    const browser = await send('Browser.getVersion');
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Network.setBlockedURLs', { urls: ['http://*', 'https://*'] });
    await send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Shanghai' });
    await send('Emulation.setDeviceMetricsOverride', { width: 340, height: 510, deviceScaleFactor: 2, mobile: false });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `
      if (${compatMoveBefore} && !Element.prototype.moveBefore) {
        Element.prototype.moveBefore = function(node, reference) { return this.insertBefore(node, reference); };
      }
      const NativeDate = Date;
      let fixtureTime = NativeDate.parse('2026-12-17T15:59:30Z');
      window.setFixtureTime = iso => { fixtureTime = NativeDate.parse(iso); };
      window.Date = class extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [fixtureTime])); }
        static now() { return fixtureTime; }
      };
    ` });
    await send('Page.navigate', { url: entry });
    await waitFor('Boolean(document.querySelector(".home-session-row"))');
    const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
    const badges = '[data-tm-cache-inline]';
    const total = '[data-tm-cache-inline=total]';
    const text = selector => evaluate(`${query(selector)}?.textContent`);
    const inspectNative = `(() => {
      const result = [];
      for (const node of document.querySelectorAll('#cost, .home-model-row, .home-session-row')) {
        const clone = node.cloneNode(true);
        for (const badge of clone.querySelectorAll('[data-tm-cache-inline]')) badge.remove();
        result.push(clone.innerText || clone.textContent);
      }
      return result;
    })()`;
    const nativeBefore = await evaluate(inspectNative);
    await evaluate('window.originalModelRow = document.querySelector(".home-model-row"); window.originalModelIcon = document.querySelector(".home-module-model .home-module-jump"); originalModelRow.closest(".home-module").focus()');
    await evaluate('fixture.enable(true)');
    await waitFor(`${query(total)}?.textContent === "缓存命中率 67.2%"`);
    assert.deepEqual(await evaluate(inspectNative), nativeBefore);
    assert.equal(await evaluate('originalModelRow === document.querySelector(".home-model-row") && document.activeElement === originalModelRow.closest(".home-module")'), true);
    await evaluate('document.activeElement.blur()');
    assert.equal(await evaluate('originalModelIcon === document.querySelector(".home-module-model .home-module-jump")'), true);
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".home-panel > .home-module")].map(el => el.querySelector(".home-module-label").textContent)'), ['模型', '会话']);
    assert.deepEqual(await evaluate('[...document.querySelectorAll("[data-tm-cache-columns] > span")].map(node => node.textContent)'), ['用量', '占比', '缓存']);
    assert.equal(await evaluate(`(() => {
      const header = [...document.querySelectorAll('[data-tm-cache-columns] > span')];
      const rows = [...document.querySelectorAll('.home-model-row')];
      return rows.every(row => ['.home-list-value', '.home-list-aux', '[data-tm-cache-inline=model]'].every(
        (selector, i) => Math.abs(row.querySelector(selector).getBoundingClientRect().right - header[i].getBoundingClientRect().right) < 1
      ));
    })()`), true);
    assert.equal(await evaluate(`(() => {
      const meta = document.querySelector('[data-key^="session-group:"] .home-session-meta');
      const description = meta.querySelector('.session-compact-description');
      const badge = meta.querySelector('[data-tm-cache-inline]');
      const meter = meta.querySelector('.home-session-context');
      const range = document.createRange();
      range.selectNodeContents(description);
      return /gpt-6.2-sol.*high.*3m/.test(description.textContent)
        && range.getBoundingClientRect().right < badge.getBoundingClientRect().left
        && badge.getBoundingClientRect().right < meter.getBoundingClientRect().left;
    })()`), true);
    assert.equal(await evaluate(`${query(total)}.previousElementSibling.matches(".total-cost-row")`), true);
    assert.equal(await evaluate('Boolean(document.querySelector(".home-module-plugin"))'), false);
    assert.equal(await text('.home-model-row[data-key="gpt-6.2-sol"] > [data-tm-cache-inline]'), '80.6%');
    assert.equal(await text('.home-model-row:last-child > [data-tm-cache-inline]'), '—');
    assert.equal(await text('[data-key^="session-group:"] [data-tm-cache-inline]'), '缓存 75%');
    assert.equal(await text('[data-key="codex:plain"] [data-tm-cache-inline=session-end]'), '缓存 90%');
    assert.equal(await text('[data-key="codex:quiet"] .home-list-value > [data-tm-cache-inline=session-compact]'), '缓存 40%');
    assert.equal(await text('[data-key="codex:missing"] .home-list-value > [data-tm-cache-inline]'), '缓存 —');
    assert.equal(await text('[data-tm-cache-inline=session-context] + .home-session-context .home-session-context-value'), '25%');
    const fitBadges = `[...document.querySelectorAll('${badges}')].every(node => {
      const rect = node.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      return rect.width > 0 && rect.right <= innerWidth && text.width <= rect.width + 1
        && getComputedStyle(node).visibility === 'visible';
    })`;
    assert.equal(await evaluate(fitBadges), true);

    const lightColor = await evaluate('getComputedStyle(document.querySelector("[data-tm-cache-inline=total]")).color');
    await evaluate('fixture.settings({ macGlassFollowSystem: false, themeColors: { bg: "#17191d", text: "#eaeef4", muted: "#a7b2c1" } })');
    await waitFor(`getComputedStyle(${query(total)}).color !== ${JSON.stringify(lightColor)}`);
    assert.equal(await evaluate(`getComputedStyle(${query(total)}).color === getComputedStyle(${query('.home-session-meta')}).color`), true);

    const replaced = await evaluate('window.oldSession = document.querySelector(".home-session-row"); fixture.repaintSession()');
    await waitFor(`Boolean(document.querySelector('.home-session-row[data-key=' + CSS.escape(${JSON.stringify(replaced)}) + '] [data-tm-cache-inline]'))`);
    assert.equal(await evaluate('oldSession.isConnected'), true);
    assert.equal(await text('[data-key^="session-group:"] [data-tm-cache-inline]'), '缓存 75%');
    for (const [cacheReadTokens, cacheWriteTokens] of [[10, 0], [0, 10]]) {
      const patch = JSON.stringify({ totalTokens: 100, inputTokens: 30, outputTokens: 20, cacheReadTokens, cacheWriteTokens });
      await evaluate(`fixture.sessionComponents({ "codex:child": ${patch}, "codex:quiet": ${patch} })`);
      await waitFor(`${query('[data-key^="session-group:"] [data-tm-cache-inline]')}.textContent === "缓存 —"
        && ${query('[data-key="codex:quiet"] [data-tm-cache-inline]')}.textContent === "缓存 —"`);
    }
    const expectTotal = value => waitFor(`${query(total)}?.textContent === ${JSON.stringify('缓存命中率 ' + value)}`);
    const modelBadge = '.home-model-row[data-key="gpt-6.2-sol"] [data-tm-cache-inline]';
    const sessionBadge = '.home-session-row[data-key="codex:plain"] [data-tm-cache-inline]';
    await evaluate('fixture.refresh({ cacheReadTokens: 51240 })');
    await expectTotal('60%');
    await evaluate('document.querySelector("#monthPeriodTab").click()');
    await waitFor('fixture.read().period === "month"');
    await expectTotal('50%');
    assert.equal(await text(modelBadge), '58.9%');
    await evaluate('document.querySelector("[data-period=today]").click()');
    await expectTotal('60%');
    assert.equal(await text(modelBadge), '80.6%');

    await evaluate('fixture.fixedBucket("2026-12-16", 4000); fixture.select("yesterday")');
    await expectTotal('40%');
    assert.equal(await text(modelBadge), '40%');
    await evaluate('fixture.select("today"); fixture.holdHistory(true); fixture.settings({ historyEnabled: true }); setFixtureTime("2026-12-17T16:00:30Z"); fixture.select("yesterday")');
    await waitFor('fixture.read().fixedStatus === "loading" && document.querySelector("#totalTokens").textContent === "—"');
    await expectTotal('—');
    assert.deepEqual(await evaluate('fixture.read()'), {
      period: 'yesterday', breakdown: 'home', fixedStatus: 'loading', cacheRead: 4000, pending: false
    });
    assert.equal(await text('#cost .usage-cost-value'), '');
    assert.equal(await text(sessionBadge), '缓存 90%');

    await evaluate('fixture.fixedBucket("2026-12-17", 2000)');
    await expectTotal('20%');
    assert.equal(await text(modelBadge), '20%');
    assert.equal(await text(sessionBadge), '缓存 90%');
    await evaluate('setFixtureTime("2026-12-17T15:59:30Z"); fixture.select("today"); fixture.settings({ historyEnabled: false, homeSessionDisplayMode: "detailed" }); fixture.refresh()');
    await expectTotal('67.2%');
    assert.equal(await evaluate('document.querySelectorAll(".home-session-row.is-compact").length'), 0);
    const saveDetailed = async (name, tokens) => {
      await waitFor(`document.querySelector("#totalTokens:not([data-token-number-animation])")?.textContent === ${JSON.stringify(tokens)}`);
      await evaluate('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))');
      assert.equal(await evaluate(fitBadges), true);
      assert.equal(await evaluate('Boolean(document.querySelector(".home-session-context .home-session-context-value"))'), true);
      await screenshot(name);
    };
    await saveDetailed('home-1.0.0-detailed-340.png', '89,400');
    for (const [read, write, expected] of [[1, 0, '<0.1%'], [0, 10, '0%'], [0, 0, '—']]) {
      await evaluate(`fixture.testRates(${read}, ${write})`);
      await expectTotal(expected);
      assert.equal(await text(modelBadge), expected);
      assert.equal(await text(sessionBadge), '缓存 ' + expected);
      const tip = '缓存命中率 ' + (expected === '—' ? '暂无数据' : expected);
      for (const selector of [total, modelBadge, sessionBadge]) {
        assert.equal(await evaluate(`${query(selector)}.title`), tip);
      }
      assert.equal(await evaluate(fitBadges), true);
      if (read) await saveDetailed('home-1.0.0-tiny-detailed-340.png', '10,000');
    }
    await evaluate('fixture.settings({ homeSessionDisplayMode: "compact" }); fixture.refresh(); fixture.disableTitles()');
    await waitFor('!document.querySelector("#homePanel").innerText.includes("Review sample output")');
    assert.equal(await text('[data-key="codex:plain"] [data-tm-cache-inline]'), '缓存 90%');
    assert.equal(await text('[data-key="codex:quiet"] [data-tm-cache-inline]'), '缓存 40%');
    const quiet = '.home-session-row[data-key="codex:quiet"]';
    await evaluate(`${query(quiet)}.dataset.key = "unmatched"`);
    await waitFor('document.querySelector(".home-session-row[data-key=unmatched] [data-tm-cache-inline]")?.textContent === "缓存 —"');
    await evaluate('document.querySelector(".home-session-row[data-key=unmatched]").dataset.key = "codex:quiet"; fixture.refresh()');
    await waitFor(`${query(quiet + ' [data-tm-cache-inline]')}?.textContent === "缓存 40%"`);

    await evaluate('document.querySelector(".home-module-model").focus()');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await waitFor(`fixture.read().breakdown === "model" && !document.querySelector('${badges}')`);
    await evaluate('document.querySelector("#backHomeButton").click()');
    await waitFor(`fixture.read().breakdown === "home" && Boolean(${query(total)})`);
    await evaluate('document.querySelector(".home-module-session").click()');
    await waitFor(`fixture.read().breakdown === "session" && !document.querySelector('${badges}')`);
    await evaluate('document.querySelector("#backHomeButton").click()');
    await waitFor(`fixture.read().breakdown === "home" && Boolean(${query(total)})`);

    // Use the installed renderer's settings control and its own translation pass.
    const { createReadingFormatter } = await import('../../cache-overview/i18n.mjs');
    const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../cache-overview/manifest.json')));
    async function selectLanguage(language, expected) {
      await evaluate('fixture.openSettings()');
      await evaluate(`(() => {
        const input = document.querySelector('#languageInput');
        input.value = ${JSON.stringify(language)};
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitFor(`document.documentElement.lang === ${JSON.stringify(expected)}`);
      await evaluate('fixture.openPlugins()');
      await waitFor(`document.querySelector('#settingsPanel').textContent.includes(${JSON.stringify(manifest.name[expected])})`);
      await evaluate('fixture.closeSettings()');
      const formatter = createReadingFormatter(expected);
      const totalReading = formatter.reading('total', { ratio: 57400 / 85400 });
      await waitFor(`${query(total)}?.textContent === ${JSON.stringify(totalReading.text)}`);
      assert.equal(await evaluate(`${query(total)}.title`), totalReading.caption);
      assert.equal(await evaluate(`${query(total)}.getAttribute('aria-label')`), totalReading.caption);
      assert.deepEqual(await evaluate('[...document.querySelectorAll("[data-tm-cache-columns] > span")].map(node => node.textContent)'),
        [formatter.labels.usage, formatter.labels.share, formatter.labels.cache]);
    }

    const geometry = `(() => {
      function rect(node) {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getBoundingClientRect();
      }
      function disjoint(nodes) {
        const bounds = nodes.filter(Boolean).map(node => {
          return node.nodeType === Node.ELEMENT_NODE && node.matches('button, .home-session-context, .home-session-cache')
            ? node.getBoundingClientRect() : rect(node);
        });
        return bounds.every((box, i) => box.left >= 0 && box.right <= innerWidth + 1 &&
          bounds.slice(i + 1).every(other => box.right <= other.left + 1 || other.right <= box.left + 1
            || box.bottom <= other.top + 1 || other.bottom <= box.top + 1));
      }
      const model = [...document.querySelectorAll('.home-model-row')].every(row =>
        disjoint([...row.querySelectorAll(':scope > .home-list-value, :scope > .home-list-aux, :scope > [data-tm-cache-inline]')]));
      const sessions = [...document.querySelectorAll('.home-session-row')].every(row => {
        const value = row.querySelector('.home-list-value');
        const badge = row.querySelector('[data-tm-cache-inline]');
        return badge && (value.contains(badge)
          ? (() => {
            const nativeText = [...value.childNodes].filter(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
            return nativeText.length > 0 && disjoint([badge, ...nativeText, row.querySelector('.home-session-ago')]);
          })()
          : disjoint([badge, row.querySelector('.home-session-context, .home-session-cache'), value]));
      });
      const jump = document.querySelector('.home-module-model .home-module-jump');
      const box = jump.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return { model, sessions, jump: Boolean(hit?.closest('.home-module-model') && box.width >= 10 && box.right <= innerWidth) };
    })()`;
    await evaluate('fixture.settings({ sessionTitlesEnabled: true, homeSessionDisplayMode: "detailed" }); fixture.refresh()');
    async function checkLayout(label) {
      assert.equal(await evaluate(fitBadges), true, label);
      await evaluate('document.querySelector(".home-module-model").scrollIntoView({ block: "center", behavior: "instant" })');
      await waitFor(`(${geometry}).jump`);
      assert.deepEqual(await evaluate(geometry), { model: true, sessions: true, jump: true }, label);
    }

    async function clickAt(selector, expectedView) {
      const point = await evaluate(`(() => {
        const node = ${query(selector)};
        node.scrollIntoView({ block: 'center', behavior: 'instant' });
        const box = node.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      })()`);
      await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
      await waitFor(`fixture.read().breakdown === ${JSON.stringify(expectedView)}`);
      await evaluate('document.querySelector("#backHomeButton").click()');
      await waitFor(`fixture.read().breakdown === "home" && Boolean(${query(total)})`);
    }


    for (const width of [340, 240]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 2, mobile: false });
      for (const mode of ['detailed', 'compact']) {
        await evaluate(`fixture.settings({ homeSessionDisplayMode: ${JSON.stringify(mode)} }); fixture.refresh()`);
        for (const language of Object.keys(manifest.name)) {
          await selectLanguage(language, language);
          assert.equal(await evaluate(`${query(quiet)}.classList.contains('is-compact')`), mode === 'compact');
          assert.equal(await evaluate(`Boolean(${query(quiet + ' .home-session-meta')})`), mode === 'detailed');
          await checkLayout(language + ' ' + mode + ' at ' + width + ' px');
        }
        await clickAt('.home-module-model .home-module-jump', 'model');
        await clickAt(quiet + ' .home-list-value', 'session');
        await screenshot(`home-1.0.0-es-${mode}-dark-${width}.png`);
        if (width === 240) {
          for (const active of [false, true]) {
            const label = active ? `stress-es-active-${mode}-240` : `stress-es-${mode}-240`;
            const stressMode = JSON.stringify(active ? 'active' : 'idle');
            await evaluate(`fixture.stressSessions(${stressMode}); fixture.enable(false)`);
            await waitFor(`!${query(total)} && Boolean(${query(remoteRow)})`);
            const before = await evaluate(stressMetrics);
            assert.ok(before.native.device.raw > before.native.device.shown);
            assert.equal(before.compact, !active && mode === 'compact');
            if (active) {
              assert.equal(before.activity, 'running');
              assert.equal(before.native.contextPercent.text, '100%');
              assert.ok(before.native.meter.shown > 0);
            } else if (mode === 'detailed') {
              assert.match(before.native.countdown.text, /Caché: [0-9]+ min/);
            } else {
              assert.equal(before.native.countdown, null);
            }
            await screenshot(`${label}-native.png`);
            await evaluate(`fixture.enable(true).then(() => fixture.stressSessions(${stressMode}))`);
            await waitFor(`Boolean(${query(remoteRow + ' [data-tm-cache-inline]')})`);
            const after = await evaluate(stressMetrics);
            await screenshot(`${label}-plugin.png`);
            fs.writeFileSync(path.join(evidence, (fromPackage ? 'package-' : 'source-') + label + '.json'),
              JSON.stringify({ before, after }, null, 2) + '\n');
            if (active) assert.match(after.rate.text, /67,9/);
            assertNativeWidths(before, after);
            await checkLayout(label);
            await clickAt(remoteRow + ' .home-list-value', 'session');
          }
          await evaluate('fixture.stressSessions(false)');
        }
      }
      await evaluate('fixture.settings({ macGlassFollowSystem: false, themeColors: { bg: "#f5f6f8", text: "#20232a", muted: "#555d69" } })');
      await checkLayout('Light theme at ' + width + ' px');
      await screenshot(`home-1.0.0-es-light-${width}.png`);
      await evaluate('fixture.settings({ macGlassFollowSystem: false, themeColors: { bg: "#17191d", text: "#eaeef4", muted: "#a7b2c1" } })');
    }

    await evaluate('Object.defineProperty(navigator, "languages", { configurable: true, value: ["fr", "ja-JP"] })');
    await selectLanguage('auto', 'ja');
    for (const [requested, expected] of [['zh', 'zh-TW'], ['', 'ja'], ['unknown', 'en']]) {
      await evaluate(`document.documentElement.lang = ${JSON.stringify(requested)}`);
      const reading = createReadingFormatter(expected).reading('total', { ratio: 57400 / 85400 });
      await waitFor(`${query(total)}?.textContent === ${JSON.stringify(reading.text)}`);
    }
    await selectLanguage('zh-CN', 'zh-CN');
    await send('Emulation.setDeviceMetricsOverride', { width: 340, height: 510, deviceScaleFactor: 2, mobile: false });

    await evaluate('fixture.settings({ sessionTitlesEnabled: true }); fixture.refresh()');
    const beforeDisable = await evaluate(inspectNative);
    await evaluate('fixture.enable(false)');
    await waitFor(`!document.querySelector('${badges}') && !document.querySelector('.plugin-content[data-plugin-target="main.home.content"]')`);
    assert.deepEqual(await evaluate(inspectNative), beforeDisable);
    assert.equal(await evaluate('document.querySelector("[data-tm-cache-columns]")'), null);
    await evaluate('fixture.repaintSession(); fixture.refresh()');
    assert.equal(await evaluate(`document.querySelectorAll('${badges}').length`), 0);
    await evaluate('fixture.enable(true)');
    await waitFor(`document.querySelectorAll('${badges}').length === 8`);
    await evaluate('fixture.openSettings(); fixture.settings({ homeSessionDisplayMode: "detailed" })');
    await waitFor(`!document.querySelector('.plugin-content[data-plugin-target="main.home.content"]')`);
    await evaluate('fixture.enable(false)');
    await evaluate(`fixture.closeSettings();
      document.documentElement.lang = 'es';
      window.dispatchEvent(new Event('languagechange'));
      document.dispatchEvent(new Event('visibilitychange'));`);
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    assert.equal(await evaluate(`Boolean(document.querySelector('${badges}'))`), false);
    if (rendererErrors || externalRequests || protocolErrors) throw new FixtureError('Unexpected Chromium activity');
    console.log('Chromium: installed renderer, 240 and 340 CSS px, seven languages, system and fallback, distinct day/month rates, stale Yesterday and recovery, tiny/zero/missing in all surfaces and tooltips, navigation and disable.');
    fs.writeFileSync(path.join(evidence, (fromPackage ? 'package-' : 'source-') + 'chromium.json'),
      JSON.stringify({ browser: browser.product, compatMoveBefore, widths: [240, 340],
        modes: ['detailed', 'compact'], widgetRegistration: 'not applicable' }, null, 2) + '\n');
  } catch (error) {
    throw new FixtureError(`${failureSummary(error)} (stderr bytes: ${stderrBytes}, renderer errors: ${rendererErrors}, external requests: ${externalRequests}, protocol errors: ${protocolErrors})`);
  } finally {
    chrome.kill();
    await exited;
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
}

main().catch(error => { console.error('Chromium: ' + failureSummary(error)); process.exitCode = 1; });
