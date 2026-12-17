'use strict';

const now = Date.parse('2026-12-17T15:59:30Z');
const model = 'gpt-6.2-sol';
function row(sessionId, input, hit, lastUsedMs, extra = {}) {
  return {
    sessionId, client: 'codex', title: 'Review sample output', latestModel: model, reasoningEffort: 'high',
    startedAt: new Date(lastUsedMs - 60000).toISOString(), lastUsedAt: new Date(lastUsedMs).toISOString(),
    models: { [model]: input + hit + 100 }, inputTokens: input, cacheReadTokens: hit,
    cacheWriteTokens: 0, outputTokens: 100, cacheReported: true,
    totalTokens: input + hit + 100, costUsd: 0.06, ...extra
  };
}

function fixtureStats(alias) {
  const sessions = {
    'codex:main': row('main', 4000, 6000, now - 3 * 60000, { title: 'Draft a sample outline', contextTokens: 32000, contextWindow: 128000 }),
    'codex:child': row('child', 1000, 9000, now - 4 * 60000, { parentSessionId: 'main', title: 'Review the outline' }),
    'codex:plain': row('plain', 1000, 9000, now - 5 * 60000, { reasoningEffort: 'medium' }),
    'codex:quiet': row('quiet', 6000, 4000, now - 45 * 60000),
    'codex:missing': row('missing', 1000, 0, now - 50 * 60000, { title: 'Summarize sample notes', cacheReported: false })
  };
  const today = {
    totalTokens: 89400, costUsd: 0.37, cacheReadTokens: 57400, cacheWriteTokens: 1200, outputTokens: 4000,
    unclassifiedTokens: 0, models: { ['openai/' + model]: 40000, [model]: 28000, 'gpt-6.1': 18400, 'claude-sonnet-4.6': 3000 },
    modelCacheReads: { ['openai/' + model]: 30000, [model]: 22000, 'gpt-6.1': 5400 },
    modelCacheWrites: { 'gpt-6.1': 1200 },
    modelOutputs: { ['openai/' + model]: 2000, [model]: 1500, 'gpt-6.1': 500 },
    capabilities: { tokenComponents: true }, sessions,
    clients: { codex: 86400, claude: 3000 }, clientCosts: { codex: 0.31, claude: 0.06 }
  };
  const month = { ...today, cacheReadTokens: 42700, modelCacheReads: { ['openai/' + model]: 21000, [model]: 17000, 'gpt-6.1': 4700 } };
  return alias({ periods: { today, month, allTime: month }, deviceId: 'fixture', updatedAt: new Date(now).toISOString() });
}

module.exports = fixtureStats;
