/**
 * 媒体 / 根路径 URL 的纯拼接逻辑（可被 Node 直接测试）。
 *
 * 核心事实（2026-12-06 实测 Tencent/WeKnora 源码 internal/router/files.go）：
 *   存储代理注册在**引擎根**：
 *     GET /files?file_path=<provider://…>
 *   而 `/api/v1/files` 只有 `presigned` / `presigned-preview` 两个子路由，
 *   前者要 HMAC 签名、后者要 Admin 角色，都不能直接取图。
 *   请求 `/api/v1/files` 会得到 Go 路由的纯文本 `404 page not found` ——
 *   这正是 Wiki / 知识条目图片「HTTP 404」的根因。
 *
 * 因此所有"把 baseUrl 拼成 /files"的地方都必须先剥掉 /api/v1 或 /api 后缀，
 * 否则当用户在设置里填了 `http://host/api/v1` 时会拼出 `/api/v1/files` 而 404。
 */

/**
 * 去掉 base URL 末尾的 `/api/v1`、`/api` 与尾斜杠。
 * @param {string} base
 * @returns {string}
 */
export function stripApiSuffix(base) {
  return String(base || '')
    .replace(/\/api\/v1\/?$/, '')
    .replace(/\/api\/?$/, '')
    .replace(/\/+$/, '');
}

/**
 * 构造根级存储代理 URL（带查询参数）。
 * @param {string} base 站点根（可含 /api/v1，会被剥掉）
 * @param {string} ref  内部存储引用，如 `local://10000/exports/a.png`
 * @returns {string}
 */
export function buildFilesUrl(base, ref) {
  return `${stripApiSuffix(base)}/files?file_path=${encodeURIComponent(String(ref || ''))}`;
}

/**
 * 构造任意根级路由 URL（不带 /api/v1 前缀）。
 * @param {string} base
 * @param {string} path 例如 `/files`
 * @returns {string}
 */
export function buildRootUrlFrom(base, path) {
  const b = stripApiSuffix(base);
  const p = String(path || '').startsWith('/') ? String(path) : `/${path}`;
  return (b || '') + p;
}
