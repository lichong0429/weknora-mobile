import {
  buildWikiPageUrl,
  readWikiFavoriteSlugs,
  toggleWikiFavoriteSlug,
  wikiFavoritesStorageKey,
  writeWikiFavoriteSlugs
} from '../src/utils/wikiPageActions.js';

let pass = 0;
const failures = [];
function eq(name, actual, expected) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) pass += 1;
  else failures.push(`${name}: actual=${JSON.stringify(actual)}, expected=${JSON.stringify(expected)}`);
}
function ok(name, value) {
  if (value) pass += 1;
  else failures.push(name);
}

class MemoryStorage {
  constructor() { this.values = new Map(); }
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(key, String(value)); }
}

console.log('=== Wiki page actions ===');
const storage = new MemoryStorage();
eq('KB-specific key', wikiFavoritesStorageKey('kb/1'), 'weknora-mobile-wiki-favorites:kb%2F1');
eq('empty store defaults to []', readWikiFavoriteSlugs('kb1', storage), []);
ok('write succeeds', writeWikiFavoriteSlugs('kb1', ['entity/a', 'concept/b'], storage));
eq('read persisted favorites', readWikiFavoriteSlugs('kb1', storage), ['entity/a', 'concept/b']);
ok('KBs are isolated', readWikiFavoriteSlugs('kb2', storage).length === 0);
writeWikiFavoriteSlugs('kb1', ['entity/a', 'entity/a', '', 4, ' concept/b '], storage);
eq('persisted values normalized and deduplicated', readWikiFavoriteSlugs('kb1', storage), ['entity/a', 'concept/b']);
eq('malformed stored data is ignored', readWikiFavoriteSlugs('broken', {
  getItem: () => '{invalid'
}), []);
eq('storage write failure is reported', writeWikiFavoriteSlugs('kb1', ['a'], {
  setItem: () => { throw new Error('quota'); }
}), false);
eq('favorite toggle adds one slug', toggleWikiFavoriteSlug(['a'], 'b'), ['a', 'b']);
eq('favorite toggle removes slug', toggleWikiFavoriteSlug(['a', 'b'], 'a'), ['b']);
eq('blank slug does nothing', toggleWikiFavoriteSlug(['a'], ' '), ['a']);

eq(
  'BrowserRouter URL encodes KB and slug',
  buildWikiPageUrl('kb/1', 'entity/a b', { origin: 'https://example.test', pathname: '/', hash: '' }),
  'https://example.test/kb/kb%2F1?tab=wiki&wikiSlug=entity%2Fa%20b'
);
eq(
  'HashRouter URL preserves the hash route',
  buildWikiPageUrl('kb1', 'entity/a', { origin: 'https://example.test', pathname: '/app/', hash: '#/kb/kb1' }),
  'https://example.test/app/#/kb/kb1?tab=wiki&wikiSlug=entity%2Fa'
);
eq('missing origin does not claim to create a share URL', buildWikiPageUrl('kb1', 'entity/a', null), '');
eq('file WebView without webUrl cannot share', buildWikiPageUrl('kb1', 'entity/a', { origin: 'null', pathname: '/android_asset/web/index.html', hash: '#/' }), '');
eq(
  'configured Web/PWA address enables exact page sharing from file WebView',
  buildWikiPageUrl('kb1', 'entity/a', { origin: 'null' }, 'https://mobile.example.test/'),
  'https://mobile.example.test/kb/kb1?tab=wiki&wikiSlug=entity%2Fa'
);
eq(
  'configured subpath and hash router are preserved',
  buildWikiPageUrl('kb1', 'entity/a', null, 'https://mobile.example.test/app/#/'),
  'https://mobile.example.test/app/#/kb/kb1?tab=wiki&wikiSlug=entity%2Fa'
);
eq(
  'configured webUrl takes precedence over current browser origin',
  buildWikiPageUrl('kb1', 'entity/a', { origin: 'https://old.example.test', pathname: '/', hash: '' }, 'https://new.example.test'),
  'https://new.example.test/kb/kb1?tab=wiki&wikiSlug=entity%2Fa'
);
eq('invalid webUrl does not create a share URL', buildWikiPageUrl('kb1', 'entity/a', null, 'javascript:alert(1)'), '');
eq('missing KB id rejected', buildWikiPageUrl('', 'entity/a', { origin: 'https://example.test' }), '');
eq('missing slug rejected', buildWikiPageUrl('kb1', '', { origin: 'https://example.test' }), '');

if (failures.length) {
  console.error(`Failed ${failures.length} checks:`);
  failures.forEach((failure) => console.error(` - ${failure}`));
  process.exit(1);
}
console.log(`Passed ${pass} checks`);
