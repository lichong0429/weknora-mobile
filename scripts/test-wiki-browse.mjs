/**
 * Wiki 分类浏览的纯逻辑回归测试。
 *
 * 钉死 2026-12-06 实测出来的四个事实：
 *   1. folders 的 page_count 是递归计数，不能直接当直接页面数；
 *   2. 未分类只能用 folder_id=''（空串），none/null/0 都是 0 条；
 *   3. 有 101 条未分类页面，必须给入口，否则分类视图反而漏内容；
 *   4. 按类型视图不能丢 index 等"非五大类"页面。
 *
 * 运行：node scripts/test-wiki-browse.mjs
 */
import {
  BROWSE_FOLDER, BROWSE_TYPE, UNFILED_ID, PAGE_SIZE,
  normalizeBrowseMode, extractFolders, extractPages, pageMeta,
  isUnfiled, planFolderRequest, planSubfolderRequest, buildFolderListCall, sortFolders,
  buildRootSections, pageKey, mergePages, hasMorePages,
  groupPagesByType, orderedTypes, typeLabel
} from '../src/utils/wikiBrowse.js';

let pass = 0;
const fails = [];

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass += 1;
  else fails.push(`${name}  实际 ${a} / 期望 ${e}`);
}
function ok(name, cond, extra) {
  if (cond) pass += 1;
  else fails.push(name + (extra ? `  → ${extra}` : ''));
}

// 实测响应结构
const ROOT_RESPONSE = {
  parent_id: '',
  folders: [
    { id: 'person', name: '人物', path: '人物', depth: 1, sort_order: 0, page_count: 20, has_children: false },
    { id: 'mof-mem', name: '金属有机骨架膜制备', path: '金属有机骨架膜制备', depth: 1, sort_order: 0, page_count: 31, has_children: true },
    { id: 'reagent', name: '化学试剂', path: '化学试剂', depth: 1, sort_order: 0, page_count: 6, has_children: false }
  ]
};
const SUB_RESPONSE = {
  parent_id: 'mof-mem',
  folders: [
    { id: 'sub-1', name: '制备方法', depth: 2, sort_order: 0, page_count: 1, has_children: false }
  ]
};
const PAGES_RESPONSE = {
  pages: [
    { slug: 'entity/a', title: 'A', page_type: 'entity', folder_id: 'person' },
    { slug: 'concept/b', title: 'B', page_type: 'concept', folder_id: 'person' }
  ],
  total: 20, page: 1, page_size: 20, total_pages: 1
};

console.log('=== 1. 模式归一化：默认分类 ===');
eq('默认分类', normalizeBrowseMode(undefined), BROWSE_FOLDER);
eq('null 回退分类', normalizeBrowseMode(null), BROWSE_FOLDER);
eq('非法值回退分类', normalizeBrowseMode('weird'), BROWSE_FOLDER);
eq('type 保留', normalizeBrowseMode(BROWSE_TYPE), BROWSE_TYPE);
eq('folder 保留', normalizeBrowseMode(BROWSE_FOLDER), BROWSE_FOLDER);

console.log('=== 2. 响应提取：folders / pages / meta ===');
{
  eq('顶层 folders', extractFolders(ROOT_RESPONSE).length, 3);
  eq('data 包裹 folders', extractFolders({ data: ROOT_RESPONSE }).length, 3);
  eq('裸数组 folders', extractFolders(ROOT_RESPONSE.folders).length, 3);
  eq('空响应', extractFolders(null), []);
  eq('无关对象', extractFolders({ foo: 1 }), []);
  eq('pages 顶层 pages 字段', extractPages(PAGES_RESPONSE).length, 2);
  eq('pages data 包裹', extractPages({ data: PAGES_RESPONSE }).length, 2);
  eq('pages items 字段', extractPages({ items: [1, 2] }).length, 2);
  eq('pages 空', extractPages(null), []);
  eq('pageMeta 顶层', pageMeta(PAGES_RESPONSE), { total: 20, totalPages: 1 });
  eq('pageMeta data 包裹', pageMeta({ data: PAGES_RESPONSE }).totalPages, 1);
  eq('pageMeta 缺失', pageMeta(null), { total: null, totalPages: null });
}

console.log('=== 3. 分类请求参数：未分类必须是空串 ===');
{
  const person = ROOT_RESPONSE.folders[0];
  eq('普通分类', planFolderRequest(person), { folder_id: 'person', page: 1, page_size: 20 });
  eq('第 2 页', planFolderRequest(person, 2), { folder_id: 'person', page: 2, page_size: 20 });
  eq('自定义 size', planFolderRequest(person, 1, 50).page_size, 50);
  eq('非法页码回退 1', planFolderRequest(person, 0).page, 1);
  eq('未分类 id 空串', planFolderRequest({ id: '' }).folder_id, '');
  eq('未分类标记', planFolderRequest({ _unfiled: true }).folder_id, '');
  eq('null folder', planFolderRequest(null).folder_id, '');
  eq('数字 id 转字符串', planFolderRequest({ id: 42 }).folder_id, '42');
  ok('绝不发 none/null/0', !['none', 'null', '0'].includes(planFolderRequest(null).folder_id));
  eq('UNFILED_ID 常量', UNFILED_ID, '');
  eq('PAGE_SIZE 常量', PAGE_SIZE, 20);
}

console.log('=== 3b. 未分类必须把 folder_id= 拼进 path（get() 会丢空串参数）===');
{
  const normal = buildFolderListCall('kb1', { id: 'person' }, 2, 20);
  eq('普通分类 path 无 query', normal.path, '/knowledgebase/kb1/wiki/pages');
  eq('普通分类 params 带 folder_id', normal.params, { folder_id: 'person', page: 2, page_size: 20 });
  const unfiled = buildFolderListCall('kb1', { id: '' }, 1, 20);
  eq('未分类 path 带空串 query', unfiled.path, '/knowledgebase/kb1/wiki/pages?folder_id=');
  eq('未分类 params 不含 folder_id（否则会被 get 丢掉且无意义）', unfiled.params, { page: 1, page_size: 20 });
  const nullFolder = buildFolderListCall('kb1', null);
  ok('null folder 也走未分类 path', nullFolder.path.endsWith('?folder_id='));
  // 模拟 client.js get() 的参数过滤行为，证明空串 params 确实发不出去
  const asQuery = (params) => Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  eq('get() 会丢掉空串 folder_id', asQuery({ folder_id: '', page: 1 }).length, 1);
}

console.log('=== 4. 子分类请求：根节点无父级 ===');
eq('普通分类有 parent_id', planSubfolderRequest('mof-mem'), { parent_id: 'mof-mem' });
eq('根节点返回 null', planSubfolderRequest(''), null);
eq('null 返回 null', planSubfolderRequest(null), null);
{
  const sub = extractFolders(SUB_RESPONSE);
  eq('子分类解析', sub.length, 1);
  eq('子分类 id', sub[0].id, 'sub-1');
  ok('has_children 递归标记保留', sub[0].has_children === false);
}

console.log('=== 5. 未分类判定与根节点组装 ===');
{
  ok('空 id 是未分类', isUnfiled({ id: '' }));
  ok('_unfiled 标记', isUnfiled({ id: 'x', _unfiled: true }));
  ok('正常分类不是未分类', !isUnfiled(ROOT_RESPONSE.folders[0]));
  const roots = buildRootSections(ROOT_RESPONSE.folders, 101);
  eq('根分类数（含未分类）', roots.length, 4);
  eq('未分类在最后', roots[3].name, '未分类');
  eq('未分类 id 是空串', roots[3].id, UNFILED_ID);
  eq('未分类 page_count', roots[3].page_count, 101);
  ok('未分类标记', roots[3]._unfiled === true);
  ok('正常分类不带未分类标记', roots[0]._unfiled === false);
  eq('未分类为 0 时不加入口', buildRootSections(ROOT_RESPONSE.folders, 0).length, 3);
  eq('负总数不加入口', buildRootSections(ROOT_RESPONSE.folders, -1).length, 3);
  eq('NaN 总数不加入口', buildRootSections(ROOT_RESPONSE.folders, 'abc').length, 3);
  eq('递归 page_count 保留', roots[1].page_count, 31);
}

console.log('=== 6. 分页合并：首页替换、后续去重追加 ===');
{
  const first = mergePages([], extractPages(PAGES_RESPONSE), 1);
  eq('首页条数', first.length, 2);
  eq('首页覆盖旧数据', mergePages([{ slug: 'stale' }], extractPages(PAGES_RESPONSE), 1).length, 2);
  const page2 = [{ slug: 'concept/b', title: 'B 重复' }, { slug: 'entity/c', title: 'C' }];
  const merged = mergePages(first, page2, 2);
  eq('追加后条数', merged.length, 3);
  eq('重复 slug 保留旧值', merged[1].title, 'B');
  eq('新页追加', merged[2].slug, 'entity/c');
  eq('无 slug 用 id 去重', mergePages([{ id: 'x' }], [{ id: 'x' }, { id: 'y' }], 2).length, 2);
  eq('无键对象不去重', mergePages([{ title: 'a' }], [{ title: 'a' }], 2).length, 2);
  eq('pageKey slug 优先', pageKey({ slug: 'entity/a', id: 'x' }), 'entity/a');
  eq('pageKey id 兜底', pageKey({ id: 'x' }), 'x');
  eq('pageKey 空', pageKey(null), '');
}

console.log('=== 7. 分页判定 ===');
{
  ok('total_pages=1 无下一页', !hasMorePages({ totalPages: 1 }, 1, 20));
  ok('total_pages=5 第 1 页有下一页', hasMorePages({ totalPages: 5 }, 1, 20));
  ok('total_pages=5 第 5 页无下一页', !hasMorePages({ totalPages: 5 }, 5, 100));
  ok('total 兜底有下一页', hasMorePages({ total: 42 }, 1, 20));
  ok('total 兜底到末尾', !hasMorePages({ total: 42 }, 3, 42));
  ok('无 meta 满页兜底', hasMorePages({}, 1, 20));
  ok('无 meta 不满页停止', !hasMorePages({}, 1, 5));
  ok('空 meta 不抛', !hasMorePages(null, 1, 0));
}

console.log('=== 8. 类型视图：index 与未知类型不再丢失 ===');
{
  const pages = [
    { slug: 'concept/a', page_type: 'concept' },
    { slug: 'index/1', page_type: 'index' },
    { slug: 'entity/b', page_type: 'entity' },
    { slug: 'weird/c', page_type: 'timeline' },
    { slug: 'no-type' }
  ];
  const groups = groupPagesByType(pages);
  eq('分组键数', Object.keys(groups).length, 5);
  eq('无类型归入 other', groups.other.length, 1);
  eq('index 保留', groups.index.length, 1);
  const order = orderedTypes(groups);
  eq('顺序含 index', order.includes('index'), true);
  eq('未知类型排后面', order[order.length - 1], 'timeline');
  ok('entity 在 concept 前', order.indexOf('entity') < order.indexOf('concept'));
  eq('index 标签', typeLabel('index'), '索引');
  eq('未知类型标签回退', typeLabel('timeline'), 'timeline');
  eq('空类型标签', typeLabel(''), '其他');
  eq('空输入分组', groupPagesByType(null), {});
  eq('空输入顺序', orderedTypes(null), []);
}

console.log();
if (fails.length) {
  console.log(`未通过 ${fails.length} 项：`);
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log(`全部通过（${pass} 项）`);
