// @ts-check

const components = {
  cacheReadTokens: 'modelCacheReads',
  cacheWriteTokens: 'modelCacheWrites',
  outputTokens: 'modelOutputs',
  unclassifiedTokens: 'modelUnclassifiedTokens'
};

const count = value => Number.isSafeInteger(value) && value >= 0;

function periodRate(row) {
  const { totalTokens, cacheReadTokens, cacheWriteTokens, outputTokens, unclassifiedTokens } = row;
  if (![totalTokens, cacheReadTokens, outputTokens, unclassifiedTokens].every(count)) return null;
  const input = totalTokens - outputTokens - unclassifiedTokens;
  if (input <= 0 || cacheReadTokens > input) return null;
  if (cacheWriteTokens != null && (!count(cacheWriteTokens) || cacheReadTokens + cacheWriteTokens > input)) return null;
  // Some sources normalize unreported cache counts to zero.
  if (cacheReadTokens === 0 && !(cacheWriteTokens > 0)) return null;
  return { ratio: cacheReadTokens / input, partial: unclassifiedTokens > 0 };
}

export function usageRate(period) {
  if (!period || (period.capabilities?.tokenComponents !== true && !(period.unclassifiedTokens > 0))) return null;
  return periodRate(period);
}

export function modelRates(period) {
  const rates = new Map();
  if (!period?.models) return rates;
  const models = Object.entries(period.models);
  const coversTotal = count(period.totalTokens) && models.every(([, tokens]) => count(tokens))
    && models.reduce((sum, [, tokens]) => sum + tokens, 0) === period.totalTokens;
  const fields = Object.entries(components).map(([field, map]) => {
    const values = period[map] || {};
    // Host model counters are sparse. Treat an omitted value as zero only when the whole column reconciles.
    const entries = Object.entries(values);
    const closed = coversTotal && count(period[field])
      && entries.every(([key, value]) => Object.hasOwn(period.models, key) && count(value))
      && entries.reduce((sum, [, value]) => sum + value, 0) === period[field];
    return { field, values, closed };
  });
  for (const [key, totalTokens] of models) {
    if (key === '__unattributed') continue;
    const row = { totalTokens };
    for (const { field, values, closed } of fields) {
      row[field] = Object.hasOwn(values, key) ? values[key] : closed ? 0 : undefined;
    }
    rates.set(key, periodRate(row));
  }
  return rates;
}

function accountingSession(stats, key, isArchived) {
  // The host uses the monthly session unless a live daily row supersedes an archive
  // or restores nonzero Antigravity usage.
  const available = period => {
    const sessions = stats?.periods?.[period]?.sessions;
    const row = sessions && Object.hasOwn(sessions, key) ? sessions[key] : null;
    return row && row.sessionKind !== 'background-review'
      && Number.isFinite(Date.parse(row.lastUsedAt || row.startedAt || '')) ? row : null;
  };
  const month = available('month');
  const today = available('today');
  if (!month) return today;
  if (!today || isArchived(today)) return month;
  const replacesZero = today.client === 'antigravity' && today.totalTokens > 0 && !(month.totalTokens > 0);
  return replacesZero || isArchived(month) ? today : month;
}

export function sessionRate(row, stats, isArchived) {
  if (!row || typeof isArchived !== 'function') return null;
  const members = row.groupRows || [row];
  let hit = 0;
  let input = 0;
  for (const member of members) {
    // The host projection omits outputTokens. Recover it from the current snapshot
    // and verify that the other counters still match the projected row.
    const source = accountingSession(stats, member.key, isArchived);
    if (!source || member.tokenDataUnavailable || source.tokenDataUnavailable) return null;
    const { totalTokens, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens } = source;
    const projectedFields = ['totalTokens', 'inputTokens', 'cacheReadTokens', 'cacheWriteTokens'];
    if (!projectedFields.every(field => count(source[field]) && source[field] === member[field]) || !count(outputTokens)) return null;
    const measured = inputTokens + cacheReadTokens + cacheWriteTokens;
    if (measured + outputTokens !== totalTokens || (source.cacheReported !== true && cacheReadTokens + cacheWriteTokens === 0)) return null;
    hit += cacheReadTokens;
    input += measured;
  }
  return input > 0 ? { ratio: hit / input, partial: false } : null;
}
