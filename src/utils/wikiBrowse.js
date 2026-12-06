/**
 * Wiki 浏览模式的纯决策逻辑（不依赖 React / DOM，可直接被 Node 测试）。
 *
 * 背景（2026-12-06 实测 nas-chong WeKnora 后端）：
 *   - `/knowledgebase/{id}/wiki/folders` → { parent_id, folders: [...] }
 *     每个 folder: { id, name, path, depth, sort_order, page_count, has_children }
 *     page_count 是**递归**计数（顶层"聚多巴胺" page_count=3，但直接页面只有 1，
 *     另外 2 篇在两个子分类里）→ 不能拿它当直接页面数去翻页。
 *   - `/wiki/folders?parent_id=<id>` → 子分类列表
 *   - `/wiki/pages?folder_id=<id>` → 只返回**直接属于**该分类的页面（不含子分类）
 *   - `/wiki/pages?folder_id=`（空值）→ 未分类页面（实测 101 条）
 *     注意 `folder_id=none` / `null` / `0` 都返回 0 条，只有空字符串是"未分类"。
 *
 * 设计原则：本文件只做「决定请求什么参数 / 怎么合并结果 / 怎么分组」，
 * 不 import 任何 api 或组件，避免测试需要 mock 网络。
 */

export const BROWSE_FOLDER = 'folder';
export const BROWSE_TYPE = 'type';
export const UNFILED_ID = '';
export const PAGE_SIZE = 20;

/** 默认按分类浏览（对齐网页端）；非法值一律回退到分类，不抛错。 */
export function normalizeBrowseMode(mode) {
  return mode === BROWSE_TYPE ? BROWSE_TYPE : BROWSE_FOLDER;
}

/** folders 接口响应 → 文件夹数组。兼容 data 包裹与裸数组。 */
export function extractFolders(res) {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  const data = res.data ?? res;
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.folders)) return data.folders;
  if (Array.isArray(data?.items)) return data.items;
  return [];
}

/** pages 接口响应 → 页面数组。 */
export function extractPages(res) {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  const data = res.data ?? res;
  if (Array.isArray(data)) return data;
  const candidates = [data?.pages, data?.items, data?.results, data?.records, data?.list];
  for (const c of candidates) {
    if (Array.isArray(c)) return c;
  }
  return [];
}

/** 分页元信息。total_pages 优先，total 兜底。 */
export function pageMeta(res) {
  const data = res?.data ?? res;
  if (!data || typeof data !== 'object') return { total: null, totalPages: null };
  return {
    total: typeof data.total === 'number' ? data.total : null,
    totalPages: typeof data.total_pages === 'number' ? data.total_pages : null
  };
}

/** 未分类节点的 id 是空字符串；服务端也只有空串代表未分类。 */
export function isUnfiled(folder) {
  return !folder || folder.id == null || folder.id === '' || folder._unfiled === true;
}

/**
 * 取某个分类下页面的请求参数。
 * 未分类传 folder_id:''（空串），绝不传 'none'/'null' —— 那两种服务端返回 0 条。
 */
export function planFolderRequest(folder, page = 1, pageSize = PAGE_SIZE) {
  const p = Number.isInteger(page) && page > 0 ? page : 1;
  const size = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : PAGE_SIZE;
  return {
    folder_id: isUnfiled(folder) ? '' : String(folder.id),
    page: p,
    page_size: size
  };
}

/** 子分类请求参数；根节点（id 为空）没有父级，返回 null。 */
export function planSubfolderRequest(folderId) {
  if (folderId == null || folderId === '') return null;
  return { parent_id: String(folderId) };
}

/**
 * 分类页面列表的实际调用形态。
 *
 * 坑：api/client.js 的 get() 会丢弃空串参数（v !== '' 才 set），
 * 所以 `folder_id: ''` 发不出去，会退化成"全部页面"。
 * 未分类必须把 `folder_id=` 直接拼进 path，让 URL 构造器保留空值。
 */
export function buildFolderListCall(kbId, folder, page = 1, pageSize = PAGE_SIZE) {
  const p = planFolderRequest(folder, page, pageSize);
  const base = `/knowledgebase/${kbId}/wiki/pages`;
  if (p.folder_id === '') {
    return { path: `${base}?folder_id=`, params: { page: p.page, page_size: p.page_size } };
  }
  return { path: base, params: p };
}

/** 分类排序：sort_order 升序，其次按中文名称。不修改入参。 */
export function sortFolders(folders) {
  return [...(Array.isArray(folders) ? folders : [])].sort((a, b) => {
    const so = Number(a?.sort_order ?? 0) - Number(b?.sort_order ?? 0);
    if (so !== 0) return so;
    return String(a?.name || '').localeCompare(String(b?.name || ''), 'zh-CN');
  });
}

/**
 * 根分类 + 未分类入口。
 * 未分类总数 > 0 才追加，且固定放在最后，避免把"未分类"混进真实分类。
 */
export function buildRootSections(folders, unfiledTotal) {
  const roots = sortFolders(folders).map((f) => ({ ...f, _unfiled: false }));
  const n = Number(unfiledTotal);
  if (Number.isFinite(n) && n > 0) {
    roots.push({
      id: UNFILED_ID,
      name: '未分类',
      path: '',
      depth: 0,
      page_count: n,
      has_children: false,
      _unfiled: true
    });
  }
  return roots;
}

/** 页面去重键：slug 优先（分层 slug 稳定），其次 id。 */
export function pageKey(page) {
  if (!page) return '';
  const raw = page.slug ?? page.id ?? page.page_id ?? '';
  return String(raw);
}

/** 分页合并：首页替换，后续页按 slug 去重追加。 */
export function mergePages(prev, incoming, page = 1) {
  const base = page > 1 && Array.isArray(prev) ? prev : [];
  const seen = new Set(base.map(pageKey).filter(Boolean));
  const out = [...base];
  for (const item of Array.isArray(incoming) ? incoming : []) {
    const k = pageKey(item);
    if (k && seen.has(k)) continue;
    if (k) seen.add(k);
    out.push(item);
  }
  return out;
}

/** 是否还有下一页：total_pages → total → "满页就继续"兜底。 */
export function hasMorePages(meta, currentPage, loadedCount, pageSize = PAGE_SIZE) {
  const m = meta || {};
  const page = Number.isInteger(currentPage) && currentPage > 0 ? currentPage : 1;
  const loaded = Number.isInteger(loadedCount) && loadedCount >= 0 ? loadedCount : 0;
  if (typeof m.totalPages === 'number' && m.totalPages > 0) return page < m.totalPages;
  if (typeof m.total === 'number' && m.total >= 0) return loaded < m.total;
  return loaded >= pageSize;
}

/** 按类型视图：把 index 等"非五大类"类型也保留，不再静默丢弃。 */
export const TYPE_ORDER = ['summary', 'entity', 'concept', 'synthesis', 'comparison', 'index', 'other'];
export const TYPE_LABELS = {
  summary: '摘要',
  entity: '实体',
  concept: '概念',
  synthesis: '综合',
  comparison: '对比',
  index: '索引',
  other: '其他'
};

export function groupPagesByType(pages) {
  const groups = {};
  for (const p of Array.isArray(pages) ? pages : []) {
    const t = p?.page_type || 'other';
    if (!groups[t]) groups[t] = [];
    groups[t].push(p);
  }
  return groups;
}

/** 已知类型按固定顺序，未知类型按名称排在其后（不丢页面）。 */
export function orderedTypes(groups) {
  const keys = Object.keys(groups || {});
  const known = TYPE_ORDER.filter((t) => keys.includes(t));
  const unknown = keys.filter((k) => !TYPE_ORDER.includes(k)).sort();
  return [...known, ...unknown];
}

export function typeLabel(type) {
  return TYPE_LABELS[type] || type || '其他';
}
