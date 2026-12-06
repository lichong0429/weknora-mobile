<!-- 发版前请将本文件内容替换为「当版」说明；若留空或删除本文件，CI 会自动回退为 Full Changelog 链接。 -->

# WeKnora Mobile v2.0.2

修掉 Wiki 页面里两个长期存在的问题：**图片全部 404** 和 **公式不渲染**。

## 修复一：Wiki / 知识条目图片「[图片加载失败] HTTP 404」

**现象**：Wiki 正文里的图片一张都显示不出来，提示 `[图片加载失败] HTTP 404`，后面跟着 `resource://…` 或 `local://…` 的引用。

**根因是请求路径错了，不是图片丢了**。对照 WeKnora 后端源码（`internal/router/files.go`），存储代理注册在**引擎根** `GET /files?file_path=…`，而 `/api/v1/files` 只有 `presigned`（需 HMAC 签名）和 `presigned-preview`（需 Admin 角色）两个子路由。客户端一直在请求 `/api/v1/files`，Go 路由层直接返回纯文本 `404 page not found`。

实测对比（同一个引用）：

| 请求路径 | 结果 |
|---|---|
| `/api/v1/files?file_path=…` | **404** `page not found` |
| `/files?file_path=…` | **200**，图片正常（png 735 KB / jpeg 111 KB） |

**修复内容**：
- 图片字节统一改走根路径 `/files`（新增 `getRootBlob`）
- 顺手修掉第二种触发方式：当设置里把地址填成 `http://host/api/v1` 时，旧的拼接逻辑仍会得到 `/api/v1/files`。现在统一剥掉 `/api/v1`、`/api` 后缀再拼接
- 把这段拼接逻辑抽成可测模块 `src/utils/mediaUrl.js`，26 项回归测试 + 变异检验（还原旧 bug 会红 9 项）

## 修复二：公式没有正常渲染

**现象**：部分 Wiki 页面的公式显示成一串 `\(` `\)` `\[` `\]` 和反斜杠命令，完全没排版。

**根因是分隔符方言不一致**。WeKnora 生成的正文混用两种写法：

| 写法 | remark-math 是否识别 | 实测页面数（24 库 / 222 页） |
|---|---|---|
| `$…$` / `$$…$$` | ✅ 识别 | 16 页 |
| `\(…\)` / `\[…\]` | ❌ **不识别**，原样输出 | 5 页 + 3 页 |

**修复内容**：
- 新增 `src/utils/wikiMath.js`：渲染前把 `\(…\)` → `$…$`、`\[…\]` → `$$…$$`
- 三条边界都做了保护：
  - 代码块（` ``` `）与行内代码里的 `\(` 不动（用占位符摘出）
  - `\[Zn(HPO₄)(H₂PO₄)\]` 这类**化学式**（含 Unicode 上下标）不转成公式，避免被排成斜体或触发 KaTeX 报错
  - 已是 `$…$` 的内容不二次包裹（幂等）
- 用真实故障页做端到端对比（`【分子间相互作用】concept/pei-wei-ju-he-wu`，25 个 `\(…\)` + 3 个 `\[…\]`、0 个 `$`）：

| | KaTeX 渲染数 | 错误 | 残留分隔符 |
|---|---|---|---|
| 修复前 | **0** | 0 | 0 |
| 修复后 | **105** | 0 | 0 |

## 工程说明

- 新增测试：`test-media-url`（26 项）、`test-wiki-math`（31 项），均已接入 `npm run check`
- 两处新逻辑都做了**变异检验**：还原旧实现后测试立即报红
- 顺带修正了一个验证盲区：APK 实际用 `vite build --config vite.config.webview.js`（`base: './'`、入口 `index-webview.html`、输出 `dist-webview`），与 `npm run build` 的产物不同；本次改动均已在真实 WebView 产物上验证构建通过
- 全库扫描确认 222 个 wiki 页面中 **0 页**走 HTML 渲染路径，因此公式问题与 HTML/Markdown 判定无关，纯属分隔符方言
