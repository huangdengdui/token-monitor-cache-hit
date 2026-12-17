// Expose fixture controls after the packaged renderer has loaded.
window.fixtureHost = {
  openSettings: () => openSettingsPanel(),
  openPlugins: () => setSettingsSectionExpanded('plugins', true),
  closeSettings: () => document.querySelector('#settingsButton').click(),
  enable: enabled => pluginApi.setEnabled('cache-overview', enabled),
  refresh(stats) {
    state.stats = sessionStatsForDisplay(stats);
    render();
  },
  settings(patch) {
    setRendererSettings({ ...state.settings, ...patch });
    applyVisibleSettingsAppearance();
    render();
  },
  select(period) {
    if (setPeriod(period)) render();
  },
  read: () => ({
    period: state.period, breakdown: state.breakdown, fixedStatus: state.fixedPeriodSnapshot?.status,
    cacheRead: state.stats?.periods?.[state.period]?.cacheReadTokens,
    pending: state.stats?.pendingPeriods?.includes(state.period) === true
  }),
  repaintSession() {
    const module = document.querySelector('.home-module-session');
    const row = module.querySelector('.home-session-row');
    const key = row.dataset.key;
    let runTick;
    const setTimeout = window.setTimeout;
    try {
      window.setTimeout = callback => { runTick = callback; return 0; };
      scheduleHomeSessionRepaint();
    } finally {
      window.setTimeout = setTimeout;
    }
    row.querySelector("[data-tm-cache-inline]")?.remove();
    runTick();
    return key;
  }
};
