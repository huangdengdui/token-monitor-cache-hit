import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { modelRates, sessionRate, usageRate } from '../../cache-overview/metrics.mjs';
import { encodePackage, sourceDirectory } from '../../scripts/build.mjs';

const require = createRequire(import.meta.url);
const { load } = require('./installed-host.cjs');
const fixtureStats = require('./synthetic.cjs');
const { projectModelAliasStats } = load('src/electron/modelAliasPresentation.js');

test('Host aliases and sparse model counters agree with the period totals', () => {
  const { today } = fixtureStats(raw => projectModelAliasStats(raw, { 'openai/gpt-6.2-sol': 'gpt-6.2-sol' }, { grouping: 'off' })).periods;
  assert.equal(usageRate(today).ratio, 57400 / 85400);
  const models = modelRates(today);
  assert.equal(models.has('openai/gpt-6.2-sol'), false);
  assert.equal(models.get('gpt-6.2-sol').ratio, 52000 / 64500);
  assert.equal(models.get('claude-sonnet-4.6'), null);
  const partial = { ...today, unclassifiedTokens: 100 };
  assert.equal(usageRate(partial).partial, true);
  assert.equal(models.has('__unattributed'), false);
  assert.equal(modelRates({ ...today, modelOutputs: {} }).get('gpt-6.2-sol'), null);
});

const { recentSessionRows } = load('src/electron/renderer/edgeDock/presentation.js');
const { isArchivedSession } = load('src/shared/sessionLive.js');

function nativeRates(stats) {
  return new Map(recentSessionRows(stats, Infinity).map(row => [row.key, sessionRate(row, stats, isArchivedSession)]));
}

test('Host session rows omit output and aggregate reconciled inputs', () => {
  const stats = fixtureStats(raw => raw);
  const native = recentSessionRows(stats, Infinity);
  const group = native.find(row => row.key.startsWith('session-group:'));
  assert.equal(group.groupRows.length, 2);
  assert.equal(Object.hasOwn(group.groupRows[0], 'outputTokens'), false);
  const rates = nativeRates(stats);
  assert.equal(rates.get(group.key).ratio, 0.75);
  assert.equal(rates.get('codex:quiet').ratio, 0.4);
  assert.equal(rates.get('codex:missing'), null);

  // The daily row must not replace the monthly accounting source.
  stats.periods.today.sessions = structuredClone(stats.periods.today.sessions);
  stats.periods.today.sessions['codex:quiet'].outputTokens = 0;
  assert.equal(nativeRates(stats).get('codex:quiet').ratio, 0.4);
  delete stats.periods.month.sessions['codex:quiet'].outputTokens;
  assert.equal(nativeRates(stats).get('codex:quiet'), null);
});

test('An unreconciled read or write invalidates the session and its group', () => {
  for (const [cacheReadTokens, cacheWriteTokens] of [[10, 0], [0, 10]]) {
    const stats = fixtureStats(raw => raw);
    const group = recentSessionRows(stats, Infinity).find(row => row.key.startsWith('session-group:'));
    const patch = { totalTokens: 100, inputTokens: 30, outputTokens: 20, cacheReadTokens, cacheWriteTokens };
    for (const key of ['codex:quiet', 'codex:child']) Object.assign(stats.periods.month.sessions[key], patch);
    // Replace the session map as the host does when it publishes an update.
    stats.periods.month.sessions = { ...stats.periods.month.sessions };
    const rates = nativeRates(stats);
    assert.equal(rates.get('codex:quiet'), null);
    assert.equal(rates.get(group.key), null);
    const quiet = stats.periods.month.sessions['codex:quiet'];
    quiet.outputTokens = 60;
    stats.periods.month.sessions = { ...stats.periods.month.sessions };
    assert.equal(nativeRates(stats).get('codex:quiet').ratio, cacheReadTokens / 40);
  }
});

test('A native row with mismatched input is unavailable', () => {
  const stats = fixtureStats(raw => raw);
  const row = recentSessionRows(stats, Infinity).find(entry => entry.key === 'codex:quiet');
  assert.equal(sessionRate({ ...row, inputTokens: row.inputTokens + 1 }, stats, isArchivedSession), null);
});

for (const [version, accepted] of [
  ['0.108.0', false], ['0.109.0', true], ['0.109.1', true], ['0.110.0', true]
]) {
  test(`official package parser ${accepted ? 'accepts' : 'rejects'} simulated host ${version}`, () => {
    const { packageDirectory, parsePackage } = load('src/electron/plugins/package.js');
    const hostManifest = load('package.json');
    const actualVersion = hostManifest.version;
    const { bytes } = encodePackage();
    try {
      // Simulate only the version reported to the installed host's parser.
      hostManifest.version = version;
      if (accepted) {
        assert.equal(parsePackage(bytes).manifest.id, 'cache-overview');
        assert.deepEqual(packageDirectory(sourceDirectory).bytes, bytes);
      } else {
        const incompatible = /package requires an incompatible Token Monitor version/;
        assert.throws(() => parsePackage(bytes), incompatible);
        assert.throws(() => packageDirectory(sourceDirectory), incompatible);
      }
    } finally {
      hostManifest.version = actualVersion;
    }
  });
}

test('official parser and managed installer validate imports and synthetic version ordering', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { fileURLToPath } = require('node:url');
  const { createPluginManager } = load('src/electron/plugins/manager.js');
  const { createManagedPlugins } = load('src/electron/plugins/managed.js');
  const { packageDirectory, parsePackage } = load('src/electron/plugins/package.js');
  const source = fileURLToPath(new URL('../../cache-overview', import.meta.url));
  const builtFile = fileURLToPath(new URL('../../dist/cache-overview-1.0.0.tmplugin', import.meta.url));
  const pkg = packageDirectory(source);
  assert.equal(load('package.json').version, '0.109.0');
  const built = encodePackage(source);
  assert.deepEqual(pkg.bytes, built.bytes);
  if (fs.existsSync(builtFile)) assert.deepEqual(built.bytes, fs.readFileSync(builtFile));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-cache-managed-'));
  const id = 'cache-overview';
  const userDir = path.join(scratch, 'plugins');
  const dataDir = path.join(scratch, 'data');
  const settings = { pluginsEnabled: true };
  const getSettings = () => settings;
  let language = 'en';
  const getLocale = () => language;
  const manager = createPluginManager({ userDir, dataDir, getSettings, getLocale,
    saveStates: states => { settings.pluginStates = states; } });
  const managed = createManagedPlugins({ root: path.join(scratch, 'managed'), userDir, dataDir, manager, getSettings, getLocale,
    saveSettings: patch => Object.assign(settings, patch) });
  try {
    const release = path.join(scratch, built.filename);
    fs.writeFileSync(release, built.bytes);
    managed.recover();
    for (const locale of [...Object.keys(pkg.rawManifest.name), 'fr']) {
      language = locale;
      const expected = pkg.rawManifest.name[locale] ? locale : 'en';
      const preview = managed.previewDirectory(source);
      assert.equal(preview.name, pkg.rawManifest.name[expected]);
      assert.equal(preview.description, pkg.rawManifest.description[expected]);
      assert.equal(preview.views[0].title, pkg.rawManifest.views[0].title[expected]);
      managed.cancel(preview.token);
    }
    const directory = managed.previewDirectory(source);
    assert.equal(directory.operation, 'install');
    await managed.install(directory.token);
    assert.equal(manager.hasActive(), false);
    manager.setEnabled(id, true);
    assert.equal(manager.hasActive(), true);
    for (const locale of Object.keys(pkg.rawManifest.name)) {
      language = locale;
      manager.settingsChanged();
      assert.equal(manager.list().plugins[0].name, pkg.rawManifest.name[locale]);
      assert.equal(manager.list().plugins[0].views[0].title, pkg.rawManifest.views[0].title[locale]);
    }

    const fixturePath = path.join(scratch, 'higher-version.tmplugin');
    const syntheticVersion = '99.0.0';
    const envelope = JSON.parse(pkg.bytes);
    envelope.manifest.version = syntheticVersion;
    fs.writeFileSync(fixturePath, JSON.stringify(envelope));
    assert.equal(parsePackage(fs.readFileSync(fixturePath)).manifest.version, syntheticVersion);
    const update = managed.previewFile(fixturePath);
    assert.equal(update.operation, 'update');
    await managed.install(update.token, { trustUpdate: true });
    assert.equal(managed.describe(id).version, syntheticVersion);
    for (const preview of [() => managed.previewDirectory(source), () => managed.previewFile(release)]) {
      assert.throws(preview, /update must have a newer version/);
    }
    await managed.rollback(id);
    assert.equal(managed.describe(id).version, pkg.manifest.version);
    await managed.uninstall(id);
    const file = managed.previewFile(release);
    assert.equal(file.operation, 'install');
    await managed.install(file.token, { trustInstall: true });
    assert.equal(managed.describe(id).version, '1.0.0');
    assert.equal(manager.hasActive(), true);
  } finally {
    managed.dispose();
    await manager.dispose();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
