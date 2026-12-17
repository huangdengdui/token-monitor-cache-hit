export const messages = {
  en: {
    rate: 'Cache hit rate', cache: 'Cache', usage: 'Usage', share: 'Share',
    unavailable: 'No data', partial: 'measured portion', reading: '{label} {value}',
    detail: '{label}: {value}', partialDetail: '{reading} ({partial})'
  },
  'zh-CN': {
    rate: '缓存命中率', cache: '缓存', usage: '用量', share: '占比',
    unavailable: '暂无数据', partial: '已测部分', reading: '{label} {value}',
    detail: '{label} {value}', partialDetail: '{reading}（{partial}）'
  },
  'zh-TW': {
    rate: '快取命中率', cache: '快取', usage: '用量', share: '占比',
    unavailable: '無資料', partial: '已測部分', reading: '{label} {value}',
    detail: '{label} {value}', partialDetail: '{reading}（{partial}）'
  },
  ja: {
    rate: 'キャッシュヒット率', cache: 'キャッシュ', usage: '使用量', share: '割合',
    unavailable: 'データなし', partial: '計測済みの範囲', reading: '{label} {value}',
    detail: '{label}：{value}', partialDetail: '{reading}（{partial}）'
  },
  ko: {
    rate: '캐시 적중률', cache: '캐시', usage: '사용량', share: '비중',
    unavailable: '데이터 없음', partial: '측정된 부분', reading: '{label} {value}',
    detail: '{label}: {value}', partialDetail: '{reading} ({partial})'
  },
  'pt-BR': {
    rate: 'Taxa de acerto do cache', cache: 'Cache', usage: 'Uso', share: 'Parcela',
    unavailable: 'Sem dados', partial: 'parte medida', reading: '{label} {value}',
    detail: '{label}: {value}', partialDetail: '{reading} ({partial})'
  },
  es: {
    rate: 'Tasa de aciertos de caché', cache: 'Caché', usage: 'Uso', share: 'Cuota',
    unavailable: 'Sin datos', partial: 'parte medida', reading: '{label} {value}',
    detail: '{label}: {value}', partialDetail: '{reading} ({partial})'
  }
};

function matchLocale(value) {
  const tag = String(value || '').trim().replaceAll('_', '-').toLowerCase();
  const [language, ...subtags] = tag.split('-');
  if (language === 'zh') {
    if (!subtags.length || subtags[0] === 'hant' || subtags.some(part => ['tw', 'hk', 'mo'].includes(part))) return 'zh-TW';
    if (subtags[0] === 'hans' || subtags.some(part => ['cn', 'sg', 'my'].includes(part))) return 'zh-CN';
  }
  if (language === 'pt') return 'pt-BR';
  if (tag === 'kr') return 'ko';
  return ['en', 'ja', 'ko', 'es'].includes(language) ? language : undefined;
}

export function resolveLocale(language, preferredLanguages = []) {
  const tag = String(language || '').trim().toLowerCase();
  if (tag && tag !== 'auto') return matchLocale(tag) ?? 'en';
  return preferredLanguages.map(matchLocale).find(Boolean) ?? 'en';
}

export function createReadingFormatter(locale) {
  const labels = messages[locale] ?? messages.en;
  const percent = new Intl.NumberFormat(Object.hasOwn(messages, locale) ? locale : 'en', {
    style: 'percent', maximumFractionDigits: 1
  });
  const zero = percent.format(0);
  const threshold = percent.format(0.001);
  const interpolate = (template, values) => template.replace(/\{(\w+)\}/g, (_, key) => values[key]);

  return {
    labels,
    reading(kind, rate) {
      const rounded = rate ? percent.format(rate.ratio) : '—';
      const value = rate?.ratio > 0 && rounded === zero ? '<' + threshold : rounded;
      const label = kind === 'total' ? labels.rate : labels.cache;
      const text = kind === 'model' ? value : interpolate(labels.reading, { label, value });
      const detail = interpolate(labels.detail, { label: labels.rate, value: rate ? value : labels.unavailable });
      const caption = rate?.partial
        ? interpolate(labels.partialDetail, { reading: detail, partial: labels.partial })
        : detail;
      return { text, caption };
    }
  };
}
