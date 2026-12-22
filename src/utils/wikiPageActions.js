const FAVORITES_PREFIX = 'weknora-mobile-wiki-favorites:';

export function wikiFavoritesStorageKey(kbId) {
  return `${FAVORITES_PREFIX}${encodeURIComponent(String(kbId ?? ''))}`;
}

function normalizeSlugs(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .filter((slug) => typeof slug === 'string')
    .map((slug) => slug.trim())
    .filter(Boolean))];
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export function readWikiFavoriteSlugs(kbId, storage) {
  const target = resolveStorage(storage);
  if (kbId === undefined || kbId === null || String(kbId) === '' || !target) return [];
  try {
    const parsed = JSON.parse(target.getItem(wikiFavoritesStorageKey(kbId)) || '[]');
    return normalizeSlugs(parsed);
  } catch {
    return [];
  }
}

export function writeWikiFavoriteSlugs(kbId, slugs, storage) {
  const target = resolveStorage(storage);
  if (kbId === undefined || kbId === null || String(kbId) === '' || !target) return false;
  try {
    target.setItem(wikiFavoritesStorageKey(kbId), JSON.stringify(normalizeSlugs(slugs)));
    return true;
  } catch {
    return false;
  }
}

export function toggleWikiFavoriteSlug(slugs, slug) {
  const normalized = typeof slug === 'string' ? slug.trim() : '';
  const current = normalizeSlugs(slugs);
  if (!normalized) return current;
  return current.includes(normalized)
    ? current.filter((item) => item !== normalized)
    : [...current, normalized];
}

/**
 * Build an authenticated mobile-web route. It opens the KB detail and asks it
 * to select the Wiki tab/page; this is not an anonymous public-share URL.
 *
 * `webUrl` is the optional deployed Web/PWA address from Settings. It is
 * required inside Android WebView, whose own location is a file:// asset URL.
 */
export function buildWikiPageUrl(kbId, slug, location = globalThis.location, webUrl = '') {
  const id = typeof kbId === 'string' || typeof kbId === 'number' ? String(kbId).trim() : '';
  const pageSlug = typeof slug === 'string' ? slug.trim() : '';
  if (!id || !pageSlug) return '';

  const route = `/kb/${encodeURIComponent(id)}?tab=wiki&wikiSlug=${encodeURIComponent(pageSlug)}`;

  const configured = typeof webUrl === 'string' ? webUrl.trim() : '';
  if (/^https?:\/\//i.test(configured)) {
    const base = configured.replace(/\/+$/, '');
    if (/#\/?$/.test(base)) {
      const hashBase = base.endsWith('#/') ? base : `${base}/`;
      return `${hashBase}${route.slice(1)}`;
    }
    return `${base}${route}`;
  }

  if (!location) return '';
  const origin = String(location.origin || '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(origin)) return '';

  const pathname = String(location.pathname || '/');
  const hash = String(location.hash || '');
  if (hash.startsWith('#/')) return `${origin}${pathname}#${route}`;
  return `${origin}${route}`;
}
