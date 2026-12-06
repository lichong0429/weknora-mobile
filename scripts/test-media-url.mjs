/**
 * 媒体 URL 拼接的回归测试。
 *
 * 钉死 2026-12-06 的两个实测事实：
 *   1. 存储代理在引擎根 `/files`，`/api/v1/files` 在 Go 路由里不存在（404）；
 *   2. 用户可能把 baseUrl 填成 `http://host/api/v1`，此时若原样拼接
 *      会再次得到 `/api/v1/files` —— 这是同一 bug 的第二种触发方式。
 *
 * 运行：node scripts/test-media-url.mjs
 */
import { stripApiSuffix, buildFilesUrl, buildRootUrlFrom } from '../src/utils/mediaUrl.js';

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

console.log('=== 1. stripApiSuffix：剥掉 /api/v1 与 /api ===');
eq('裸主机不变', stripApiSuffix('http://h:8080'), 'http://h:8080');
eq('去 /api/v1', stripApiSuffix('http://h:8080/api/v1'), 'http://h:8080');
eq('去 /api/v1/（尾斜杠）', stripApiSuffix('http://h:8080/api/v1/'), 'http://h:8080');
eq('去 /api', stripApiSuffix('http://h:8080/api'), 'http://h:8080');
eq('去尾斜杠', stripApiSuffix('http://h:8080/'), 'http://h:8080');
eq('https 同样处理', stripApiSuffix('https://w.example.com/api/v1'), 'https://w.example.com');
eq('带路径前缀保留', stripApiSuffix('http://h:8080/weknora/api/v1'), 'http://h:8080/weknora');
eq('空串', stripApiSuffix(''), '');
eq('null', stripApiSuffix(null), '');

console.log('=== 2. buildFilesUrl：必须落在根路径 /files ===');
{
  const ref = 'local://10000/exports/fig_Fig11.png';
  eq('裸主机', buildFilesUrl('http://h:8080', ref),
    'http://h:8080/files?file_path=' + encodeURIComponent(ref));
  eq('baseUrl 带 /api/v1 也不得出现 /api/v1/files',
    buildFilesUrl('http://h:8080/api/v1', ref),
    'http://h:8080/files?file_path=' + encodeURIComponent(ref));
  ok('结果不含 /api/v1/files', !buildFilesUrl('http://h:8080/api/v1', ref).includes('/api/v1/files'));
  ok('结果含 /files?file_path=', buildFilesUrl('http://h:8080', ref).includes('/files?file_path='));
}
{
  // resource:// handle 里的 : / 必须被编码，否则查询参数会被截断
  const res = 'resource://n6PHTdGGIkC8Fb0bqaSGbA';
  const url = buildFilesUrl('http://h:8080', res);
  ok('resource:// 被完整编码', url.includes(encodeURIComponent(res)));
  ok('不出现裸 resource://', !url.includes('?file_path=resource://'));
}
eq('空 ref 不抛错', buildFilesUrl('http://h:8080', '').startsWith('http://h:8080/files?file_path='), true);

console.log('=== 3. buildRootUrlFrom：任意根级路由 ===');
eq('根路径拼接', buildRootUrlFrom('http://h:8080', '/files'), 'http://h:8080/files');
eq('带 /api/v1 的 base', buildRootUrlFrom('http://h:8080/api/v1', '/files'), 'http://h:8080/files');
eq('无前导斜杠自动补', buildRootUrlFrom('http://h:8080', 'files'), 'http://h:8080/files');
eq('空 base（同源）', buildRootUrlFrom('', '/files'), '/files');
eq('空 base 无前导斜杠', buildRootUrlFrom('', 'files'), '/files');

console.log('=== 4. 真实配置组合（防止回归到 /api/v1/files）===');
{
  // 用 RFC 5737 文档保留地址，避免把真实内网 / Tailscale 地址写进仓库
  // （check-secrets 会把内网地址判为阻断项）
  const configs = [
    'http://198.51.100.7:8088',
    'http://198.51.100.7:8088/',
    'http://198.51.100.7:8088/api/v1',
    'http://198.51.100.7:8088/api/v1/',
    'https://weknora.example.com/api/v1'
  ];
  for (const c of configs) {
    const u = buildFilesUrl(c, 'resource://abc');
    ok(`配置 ${c} → 根路径`, u.includes('/files?file_path=') && !u.includes('/api/v1/files'), u);
  }
}

console.log();
if (fails.length) {
  console.log(`未通过 ${fails.length} 项：`);
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log(`全部通过（${pass} 项）`);
