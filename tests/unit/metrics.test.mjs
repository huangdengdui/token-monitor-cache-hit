import assert from 'node:assert/strict';
import test from 'node:test';
import { modelRates, sessionRate, usageRate } from '../../cache-overview/metrics.mjs';

const period = {
  totalTokens: 100, cacheReadTokens: 20, cacheWriteTokens: 5, outputTokens: 10,
  unclassifiedTokens: 5, capabilities: { tokenComponents: true },
  models: { aliased: 60, other: 35, __unattributed: 5 },
  modelCacheReads: { aliased: 20 }, modelCacheWrites: { other: 5 },
  modelOutputs: { aliased: 10 }, modelUnclassifiedTokens: { __unattributed: 5 }
};

test('period and model use measured inputs, prove sparse zeros and omit the unattributed row', () => {
  assert.deepEqual(usageRate(period), { ratio: 20 / 85, partial: true });
  assert.deepEqual([...modelRates(period)], [
    ['aliased', { ratio: 20 / 50, partial: false }],
    ['other', { ratio: 0, partial: false }]
  ]);
  assert.equal(modelRates({ ...period, modelOutputs: {} }).get('other'), null);
  assert.equal(usageRate({ ...period, cacheReadTokens: 86 }), null);
  assert.equal(usageRate({ ...period, cacheReadTokens: 0, cacheWriteTokens: 0 }), null);
  assert.equal(usageRate({ ...period, unclassifiedTokens: 0, capabilities: {} }), null);
  assert.equal(usageRate(null), null);
});

function row(fields) {
  return { lastUsedAt: '2026-12-17T12:00:00Z', cacheReported: true, ...fields };
}
const memberA = row({ key: 'a', inputTokens: 1, cacheReadTokens: 1, cacheWriteTokens: 0, outputTokens: 1, totalTokens: 3 });
const memberB = row({ key: 'b', inputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 1, outputTokens: 2, totalTokens: 10 });
const archived = item => item.archived === true;
const snapshot = (a, b = memberB, today = {}) => ({
  periods: { month: { sessions: { a, b } }, today: { sessions: today } }
});

test('sessions reconcile each member and aggregate by input before dividing', () => {
  const group = { groupRows: [memberA, memberB] };
  assert.deepEqual(sessionRate(group, snapshot(memberA), archived), { ratio: 1 / 10, partial: false });
  assert.equal(sessionRate(group, snapshot(memberA, { ...memberB, outputTokens: 3 }), archived), null);
  assert.equal(sessionRate({ ...memberA, inputTokens: 3 }, snapshot(memberA), archived), null);
  assert.equal(sessionRate(memberB, snapshot(memberA), archived).ratio, 0);
});

test('sessions select the host accounting source and require evidence for measured zero', () => {
  const today = { a: { ...memberA, outputTokens: 2 } };
  assert.equal(sessionRate(memberA, snapshot(memberA, memberB, today), archived).ratio, 0.5);
  assert.equal(sessionRate(memberA, snapshot({ ...memberA, archived: true }, memberB, today), archived), null);
  const zero = { ...memberB, totalTokens: 9, cacheWriteTokens: 0, cacheReported: false };
  assert.equal(sessionRate(zero, snapshot(memberA, zero), archived), null);
  assert.equal(sessionRate(zero, snapshot(memberA, { ...zero, cacheReported: true }), archived).ratio, 0);
});
