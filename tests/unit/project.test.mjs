import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createReadingFormatter, messages, resolveLocale } from '../../cache-overview/i18n.mjs';
import { encodePackage, sourceDirectory } from '../../scripts/build.mjs';
import diagnostics from '../integration/diagnostics.cjs';

const locales = ['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'pt-BR', 'es'];

test('release metadata, locale maps, and direct import file list agree', () => {
  const manifest = JSON.parse(readFileSync(join(sourceDirectory, 'manifest.json')));
  const project = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url)));
  assert.equal(manifest.id, 'cache-overview');
  assert.equal(manifest.version, project.version);
  assert.equal(manifest.tmApi, 1);
  assert.equal(manifest.engines.tokenMonitor, '>=0.109.0');
  assert.equal(manifest.author, 'huangdengdui');
  assert.deepEqual(manifest.views.map(({ id, targets, mode }) => ({ id, targets, mode })), [
    { id: 'overview', targets: ['main.home.content'], mode: 'decorate' }
  ]);
  for (const mapping of [manifest.name, manifest.description, manifest.views[0].title, messages]) {
    assert.deepEqual(Object.keys(mapping), locales);
    assert.ok(Object.values(mapping).every(Boolean));
  }
  for (const locale of locales) {
    assert.deepEqual(Object.keys(messages[locale]), Object.keys(messages.en));
    assert.ok(Object.values(messages[locale]).every(Boolean));
  }
  assert.deepEqual(readdirSync(sourceDirectory).sort(), [...manifest.files, 'manifest.json'].sort());
  assert.deepEqual(readFileSync(join(sourceDirectory, 'LICENSE')), readFileSync(new URL('../../LICENSE', import.meta.url)));
});

test('packages contain the exact source bytes and are deterministic', () => {
  const first = encodePackage();
  const second = encodePackage();
  assert.equal(first.sha256, second.sha256);
  assert.deepEqual(first.bytes, second.bytes);
  const { format, manifest, files } = JSON.parse(first.bytes);
  assert.equal(format, 2);
  assert.equal(first.filename, `${manifest.id}-${manifest.version}.tmplugin`);
  for (const [name, base64] of Object.entries(files)) {
    assert.deepEqual(Buffer.from(base64, 'base64'), readFileSync(join(sourceDirectory, name)));
  }
});

test('locale selection follows the document or system and falls back to English', () => {
  for (const locale of locales) assert.equal(resolveLocale(locale, ['ja']), locale);
  assert.equal(resolveLocale('zh'), 'zh-TW');
  assert.equal(resolveLocale('zh_hans_SG'), 'zh-CN');
  assert.equal(resolveLocale('zh-Hans-TW'), 'zh-TW');
  assert.equal(resolveLocale('', ['fr', 'pt-PT']), 'pt-BR');
  assert.equal(resolveLocale('auto', ['fr', 'zh-HK']), 'zh-TW');
  assert.equal(resolveLocale('auto', ['fr']), 'en');
  assert.equal(resolveLocale('invalid_!', ['ja']), 'en');
});

test('localized display and accessible detail distinguish missing, zero, tiny and partial', () => {
  for (const locale of locales) {
    const { labels, reading } = createReadingFormatter(locale);
    const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
    assert.equal(reading('model', null).text, '—');
    assert.ok(reading('session-end', null).caption.includes(labels.unavailable));
    assert.equal(reading('model', { ratio: 0 }).text, percent.format(0));
    const tiny = '<' + percent.format(0.001);
    assert.equal(reading('model', { ratio: 0.0001 }).text, tiny);
    assert.ok(reading('total', { ratio: 0.0001, partial: true }).caption.includes(tiny));
    assert.ok(reading('total', { ratio: 0.0001, partial: true }).caption.includes(labels.partial));
    assert.equal(reading('model', { ratio: 0.0005 }).text, percent.format(0.0005));
  }
  assert.equal(createReadingFormatter('unknown').reading('model', { ratio: 0.12 }).text, '12%');
});

test('integration failures summarize external diagnostics without echoing their contents', () => {
  const untrusted = 'private fixture path and request details';
  const error = Object.assign(new Error(untrusted), { code: 'ENOENT' });
  assert.equal(diagnostics.failureSummary(error), 'Required executable or file is missing');
  assert.equal(diagnostics.failureSummary(new Error(untrusted)), 'Unexpected fixture failure');
  const assertion = Object.assign(new Error(untrusted), { code: 'ERR_ASSERTION' });
  assertion.stack = 'Assertion failed: ' + untrusted + '\n    at check (file:///example/browser.cjs:42:7)';
  assert.equal(diagnostics.failureSummary(assertion), 'Assertion failed at browser.cjs:42');
  assert.equal(diagnostics.failureSummary(new diagnostics.FixtureError('Chromium renderer evaluation failed')),
    'Chromium renderer evaluation failed');
});
