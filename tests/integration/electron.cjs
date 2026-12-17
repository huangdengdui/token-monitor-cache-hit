'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const { FixtureError, failureSummary } = require('./diagnostics.cjs');
const fixtureStats = require('./synthetic.cjs');
const { remoteRow, stressMetrics, withRemoteSession, assertNativeWidths } = require('./session-layout.cjs');

const root = path.resolve(__dirname, '../..');

function devtools(process) {
  let buffer = '';
  let id = 0;
  const pending = new Map();
  process.stdio[4].setEncoding('utf8');
  process.stdio[4].on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) >= 0) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        const message = JSON.parse(frame);
        pending.get(message.id)?.(message);
      } catch {
        for (const respond of pending.values()) respond({ error: true });
      }
    }
  });
  process.stdio[3].on('error', () => {});
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const key = ++id;
    const timer = setTimeout(() => {
      pending.delete(key);
      reject(new FixtureError('Electron DevTools timed out: ' + method));
    }, 8000);
    pending.set(key, message => {
      clearTimeout(timer);
      pending.delete(key);
      if (message.error) reject(new FixtureError('Electron rejected command: ' + method));
      else resolve(message.result);
    });
    process.stdio[3].write(JSON.stringify({ id: key, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
  });
}

async function seed(profile, load) {
  const { createPluginManager } = load('src/electron/plugins/manager.js');
  const { createManagedPlugins } = load('src/electron/plugins/managed.js');
  const userDir = path.join(profile, 'plugins');
  const dataDir = path.join(profile, 'plugin-data');
  const settings = {
    language: 'en', pluginsEnabled: true, startAtLogin: false, clients: 'codex,claude',
    hiddenHomeModules: 'limits,tool,device,trends,subscriptions', historyEnabled: false,
    tokenNumberAnimation: 'off', showLiveTokenRate: false, homeSessionDisplayMode: 'detailed'
  };
  const getSettings = () => settings;
  const manager = createPluginManager({ userDir, dataDir, getSettings,
    saveStates: states => { settings.pluginStates = states; } });
  const managed = createManagedPlugins({ root: path.join(profile, 'plugin-manager'), userDir, dataDir, manager, getSettings,
    saveSettings: patch => Object.assign(settings, patch) });
  try {
    managed.recover();
    const preview = managed.previewFile(path.join(root, 'dist/cache-overview-1.0.0.tmplugin'));
    await managed.install(preview.token, { trustInstall: true });
    assert.equal(manager.hasActive(), true);
    fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings));
  } finally {
    managed.dispose();
    await manager.dispose();
  }
}

async function main() {
  if (!process.argv[2]?.endsWith('.app')) throw new FixtureError('Pass the Token Monitor 0.109.0 app bundle');
  const app = path.resolve(process.argv[2]);
  const { load } = require('./installed-host.cjs');
  const profileHome = fs.realpathSync(os.homedir());
  const systemTemp = fs.realpathSync(os.tmpdir());
  const scratch = fs.mkdtempSync('/private/tmp/tm-cache-electron-');
  const profile = path.join(scratch, 'profile');
  const home = path.join(scratch, 'home');
  fs.mkdirSync(home);
  const sandbox = `(version 1)
(allow default)
(deny network*)
(allow network* (local unix-socket (subpath ${JSON.stringify(scratch)})))
(allow network* (local unix-socket (subpath ${JSON.stringify(systemTemp)})))
(deny file-write* (require-all (require-not (subpath ${JSON.stringify(scratch)})) (require-not (subpath ${JSON.stringify(systemTemp)})) (require-not (literal "/dev/null"))))
(deny file-read* (subpath ${JSON.stringify(profileHome)}))
(deny process-exec (literal ${JSON.stringify(path.join(app, 'Contents/Resources/TokenMonitorWidgetReloader'))}))`;

  let electron;
  let exited;
  let stderrBytes = 0;
  let stderrTail = '';
  let widgetRegistration = false;
  try {
    await seed(profile, load);
    electron = spawn('/usr/bin/sandbox-exec', ['-p', sandbox, path.join(app, 'Contents/MacOS/Token Monitor'),
      '--no-sandbox', '--disable-gpu', '--remote-debugging-pipe', '--disable-background-networking',
      '--user-data-dir=' + profile], {
      cwd: scratch,
      env: { PATH: '/usr/bin:/bin', HOME: home, CFFIXED_USER_HOME: home, TMPDIR: systemTemp },
      stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe']
    });
    exited = once(electron, 'exit').catch(() => []);
    electron.stderr.setEncoding('utf8');
    electron.stderr.on('data', chunk => {
      stderrBytes += Buffer.byteLength(chunk);
      widgetRegistration ||= /refreshed LaunchServices host registration/.test(stderrTail + chunk);
      stderrTail = chunk.slice(-80);
    });
    const send = devtools(electron);
    const version = await send('Browser.getVersion');
    assert.match(version.userAgent, /TokenMonitor\/0\.109\.0.*Electron\//);
    const poll = async (action, label) => {
      for (let attempt = 0; attempt < 80; attempt++) {
        const result = await action();
        if (result) return result;
        await pause(100);
      }
      throw new FixtureError('Electron timed out: ' + label);
    };
    const target = await poll(async () => (await send('Target.getTargets')).targetInfos
      .find(item => item.url.includes('/app.asar/src/electron/renderer/index.html')), 'main renderer');
    const { sessionId } = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    async function evaluate(expression) {
      const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (reply.exceptionDetails) throw new FixtureError('Electron renderer evaluation failed');
      return reply.result.value;
    }
    await send('Page.bringToFront', {}, sessionId);
    await poll(() => evaluate('Boolean(window.tokenMonitor?.plugins && typeof render === "function")'), 'packaged renderer and preload');
    const model = load('src/electron/modelAliasPresentation.js').projectModelAliasStats;
    const stats = fixtureStats(raw => model(raw, { 'openai/gpt-6.2-sol': 'gpt-6.2-sol' }, { grouping: 'off' }));
    const { createReadingFormatter } = await import('../../cache-overview/i18n.mjs');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'cache-overview/manifest.json')));
    const localizedNames = [];
    const snapshot = `state.stats = sessionStatsForDisplay(${JSON.stringify(stats)}); render();`;
    const selector = 'document.querySelector("[data-tm-cache-inline=total]")';
    await evaluate(snapshot);
    await poll(() => evaluate(`Boolean(${selector})`), 'first synthetic Home paint');
    for (const requested of [...Object.keys(manifest.name), 'auto']) {
      if (requested === 'auto') {
        await evaluate('Object.defineProperty(navigator, "languages", { configurable: true, value: ["ja-JP"] })');
      }
      await evaluate(`(() => {
        document.querySelector('#settingsButton').click();
        const input = document.querySelector('#languageInput');
        input.value = ${JSON.stringify(requested)};
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      const { locale: expected } = await poll(async () => {
        const settings = await evaluate('window.tokenMonitor.getSettings()');
        return settings.language === requested && Object.hasOwn(manifest.name, settings.locale) && settings;
      }, 'host language and resolved locale: ' + requested);
      if (requested !== 'auto') assert.equal(expected, requested);
      await poll(() => evaluate(`document.documentElement.lang === ${JSON.stringify(expected)}`),
        'document language follows the host locale: ' + expected);
      const listed = await poll(async () => {
        const { plugins } = await evaluate('window.tokenMonitor.plugins.list()');
        return plugins.find(item => item.id === manifest.id && item.name === manifest.name[expected]);
      }, 'plug-in name in host locale: ' + expected);
      assert.equal(listed.description, manifest.description[expected]);
      assert.equal(listed.views[0].title, manifest.views[0].title[expected]);
      await evaluate('setSettingsSectionExpanded("plugins", true)');
      await poll(() => evaluate(`document.querySelector('#pluginSettingsList').innerText.includes(${JSON.stringify(listed.name)})`),
        'visible plug-in card: ' + requested);
      localizedNames.push([requested, expected, listed.name]);
      await evaluate(`${snapshot} document.querySelector('#settingsButton').click()`);
      const reading = createReadingFormatter(expected).reading('total', { ratio: 57400 / 85400 });
      await poll(() => evaluate(`${selector}?.textContent === ${JSON.stringify(reading.text)}`),
        'Home after switching language: ' + requested + ' (' + expected + ')');
    }
    for (const [requested, expected] of [['zh', 'zh-TW'], ['unknown', 'en']]) {
      const reading = createReadingFormatter(expected).reading('total', { ratio: 57400 / 85400 });
      await poll(() => evaluate(`(async () => {
        document.documentElement.lang = ${JSON.stringify(requested)};
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return ${selector}?.getAttribute('aria-label') === ${JSON.stringify(reading.caption)};
      })()`), 'fallback: ' + requested);
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 240, height: 800, deviceScaleFactor: 2, mobile: false }, sessionId);
    await evaluate(`(() => {
      const NativeDate = Date;
      const now = NativeDate.parse('2026-12-17T15:59:30Z');
      window.Date = class extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
      };
    })()`);
    const evidence = path.join(root, 'dist/evidence');
    fs.mkdirSync(evidence, { recursive: true });
    const stress = {};
    const evaluateStress = data => evaluate(`state.stats = sessionStatsForDisplay(${data}); render();
      document.querySelector(${JSON.stringify(remoteRow)})?.scrollIntoView({ block: 'center' });`);
    assert.equal(await evaluate('innerWidth'), 240);
    for (const [mode, active] of [['detailed', false], ['compact', false], ['detailed', true], ['compact', true]]) {
      const stressInput = JSON.stringify(withRemoteSession(stats, { active }));
      await evaluate(`window.tokenMonitor.updateSettings({ language: 'es', homeSessionDisplayMode: ${JSON.stringify(mode)} })`);
      await poll(() => evaluate(`state.settings.homeSessionDisplayMode === ${JSON.stringify(mode)} && document.documentElement.lang === 'es'`), 'host mode and language');
      await evaluate('window.tokenMonitor.plugins.setEnabled("cache-overview", false)');
      await poll(() => evaluate(`!${selector}`), 'plug-in disable through real IPC');
      await evaluateStress(stressInput);
      const before = await evaluate(stressMetrics);
      assert.equal(before.compact, !active && mode === 'compact');
      assert.ok(before.native.device.shown < before.native.device.raw);
      if (active) {
        assert.equal(before.activity, 'running');
        assert.equal(before.native.contextPercent.text, '100%');
        assert.ok(before.native.meter.shown > 0);
      } else if (!before.compact) {
        assert.match(before.native.countdown.text, /Caché: [0-9]+ min/);
      }
      await evaluate('window.tokenMonitor.plugins.setEnabled("cache-overview", true)');
      const badgeIsPresent = () => evaluate(`Boolean(document.querySelector(${JSON.stringify(remoteRow + ' [data-tm-cache-inline]')}))`);
      await evaluateStress(stressInput);
      await poll(async () => {
        if (await badgeIsPresent()) return true;
        await evaluateStress(stressInput);
        return false;
      }, 'remote row with cache reading: ' + mode + (active ? ' active' : ' idle'));
      const after = await evaluate(stressMetrics);
      if (active) {
        fs.writeFileSync(path.join(evidence, `electron-active-${mode}-240.json`),
          JSON.stringify({ before, after }, null, 2) + '\n');
        assert.match(after.rate.text, /67,9/);
      }
      assertNativeWidths(before, after);
      stress[active ? 'active-' + mode : mode] = { before, after };
    }
    await evaluate('window.tokenMonitor.plugins.setEnabled("cache-overview", false)');
    await poll(() => evaluate(`!${selector}`), 'plug-in disable through real IPC');
    assert.equal(fs.existsSync(path.join(profile, 'mac-widget-launchservices-registration.json')), false);
    assert.equal(widgetRegistration, false);
    fs.writeFileSync(path.join(evidence, 'electron.json'), JSON.stringify({ version, localizedNames, documentFallbacks: ['zh', 'unknown'], disabled: true, widgetRegistration: 'blocked', stress240: stress }, null, 2) + '\n');
    console.log('Electron: packaged renderer and real settings/plug-in IPC, seven languages and Auto, Home restoration, 240 px layout comparison, disable.');
  } catch (error) {
    throw new FixtureError(`${failureSummary(error)} (stderr bytes: ${stderrBytes}, widget registration observed: ${widgetRegistration})`);
  } finally {
    if (electron && electron.exitCode === null && electron.signalCode === null) {
      electron.kill();
      await exited;
    }
    fs.rmSync(scratch, { force: true, recursive: true });
  }
}

main().catch(error => { console.error('Electron: ' + failureSummary(error)); process.exitCode = 1; });
