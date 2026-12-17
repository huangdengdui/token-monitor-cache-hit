// Mock IPC supplies synthetic usage to the packaged renderer and compositor.
const manifest = window.fixtureManifest;
const view = manifest.views[0];
const descriptor = {
  ...view, ref: manifest.id + '/' + view.id, pluginId: manifest.id,
  entry: new URL('plugin/' + manifest.ui, location.href).href,
  css: manifest.css.map(file => new URL('plugin/' + file, location.href).href),
  revision: 'fixture'
};
let active = false;
let notifyViews;
let pluginLifecycle;
let holdHistory = false;
const stateOfPlugin = () => ({
  enabled: true, plugins: [{ id: descriptor.pluginId, name: fixtureLocalized(manifest.name),
    description: fixtureLocalized(manifest.description), status: active ? 'active' : 'disabled',
    revision: descriptor.revision, enabled: active, views: active ? [descriptor] : [] }]
});
const fixtureLocalized = value => value[document.documentElement.lang] || value.en;
const payload = surface => ({ surface, views: active ? { [descriptor.ref]: descriptor } : {} });
const settings = {
  language: 'zh-CN', hubMode: 'local', deviceId: 'fixture', currency: 'USD',
  sessionTitlesEnabled: true, showTrayIcon: false, historyEnabled: false, limitsEnabled: false,
  hiddenHomeModules: 'limits,tool,device,trends,subscriptions', tokenNumberAnimation: 'off', showLiveTokenRate: false,
  homeSessionDisplayMode: 'compact', periodTabOrder: [], trackedClients: ['codex', 'claude']
};

let stressMode;
function fixtureStats() {
  const inputs = { idle: window.fixtureStressInput, active: window.fixtureActiveStressInput };
  return structuredClone(inputs[stressMode] ?? window.fixtureInput);
}

window.tokenMonitorTrustedPlugins = {
  views: async surface => payload(surface),
  onLifecycle: callback => { pluginLifecycle = callback; },
  subscribe: () => () => {}
};
window.tokenMonitor = {
  codex: { onActiveAccount: () => {}, onLoginStatus: () => {}, accounts: async () => [] },
  antigravity: { onAccounts: () => {}, accounts: async () => [] }, mimo: { onAccounts: () => {}, accounts: async () => [] },
  opencode: { getProfiles: async () => [] },
  cursor: { status: async () => ({}) }, minimax: { getKeys: async () => [] }, limits: { accountSlots: async () => [] },
  plugins: {
    list: async () => stateOfPlugin(), catalog: async () => ({ entries: [] }),
    onViews: callback => { notifyViews = callback; }, onChanged: () => {}, setDemand: async () => {}, limitsDemand: async () => {},
    setEnabled: async (_id, enabled) => {
      await pluginLifecycle?.({ action: enabled ? 'resume' : 'release', ids: [descriptor.pluginId] });
      active = enabled;
      for (const surface of ['page', 'home', 'tray', 'settings']) notifyViews?.(payload(surface));
      return stateOfPlugin();
    }
  },
  getSettings: async () => ({ ...settings }),
  updateSettings: async patch => ({ ...Object.assign(settings, patch) }),
  getAppInfo: async () => ({ version: '0.109.0', platform: 'darwin', systemDarkUi: true }),
  getAppUpdateState: async () => ({}),
  getHubInfo: async () => ({}), getTokscaleStatus: async () => ({}),
  getDashboardHistory: async () => holdHistory ? new Promise(() => {}) : fixtureStats().historyPreview,
  getStats: async () => fixtureStats(),
  listReasonixSessions: async () => [],
  getAllTimeSessions: async () => ({}), setTrayIcons: async () => {},
  onWindowSummoned: () => {}, onWindowSummonCancelled: () => {}
};

// The fixture and app.js share the renderer document.
window.fixture = {
  enable: enabled => window.fixtureHost.enable(enabled),
  stressSessions(mode) {
    stressMode = mode;
    window.fixtureHost.refresh(fixtureStats());
  },
  openSettings: () => window.fixtureHost.openSettings(),
  openPlugins: () => window.fixtureHost.openPlugins(),
  closeSettings: () => window.fixtureHost.closeSettings(),
  refresh: patch => {
    const stats = fixtureStats();
    if (patch) Object.assign(stats.periods.today, patch);
    window.fixtureHost.refresh(stats);
  },
  sessionComponents(patches) {
    const stats = fixtureStats();
    for (const period of ['today', 'month']) {
      for (const [key, patch] of Object.entries(patches)) Object.assign(stats.periods[period].sessions[key], patch);
    }
    window.fixtureHost.refresh(stats);
  },
  fixedBucket(date, read) {
    const stats = fixtureStats();
    stats.nativeRangeWindows = { yesterday: { start: date, end: date } };
    stats.periods.yesterday = {
      ...stats.periods.today, totalTokens: 10000, cacheReadTokens: read, cacheWriteTokens: 0,
      outputTokens: 0, unclassifiedTokens: 0, models: { 'gpt-6.2-sol': 10000 },
      modelCacheReads: { 'gpt-6.2-sol': read }, modelCacheWrites: {}, modelOutputs: {}
    };
    window.fixtureHost.refresh(stats);
  },
  testRates(read, write) {
    const stats = fixtureStats();
    Object.assign(stats.periods.today, {
      totalTokens: 10000, cacheReadTokens: read, cacheWriteTokens: write, outputTokens: 0, unclassifiedTokens: 0,
      models: { 'gpt-6.2-sol': 10000 }, modelCacheReads: { 'gpt-6.2-sol': read },
      modelCacheWrites: { 'gpt-6.2-sol': write }, modelOutputs: {}, modelUnclassifiedTokens: {}
    });
    for (const period of ['today', 'month']) {
      const session = stats.periods[period].sessions['codex:plain'];
      Object.assign(session, {
        totalTokens: 10100, inputTokens: 10000 - read - write, cacheReadTokens: read,
        cacheWriteTokens: write, outputTokens: 100, cacheReported: read + write > 0
      });
    }
    window.fixtureHost.refresh(stats);
  },
  select: period => window.fixtureHost.select(period),
  holdHistory: value => { holdHistory = value; },
  settings: patch => window.fixtureHost.settings(Object.assign(settings, patch)),
  read: () => window.fixtureHost.read(),
  repaintSession: () => window.fixtureHost.repaintSession(),
  disableTitles: () => window.fixture.settings({ sessionTitlesEnabled: false })
};
