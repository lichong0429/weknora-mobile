# WeKnora Mobile v2.1.0

Wiki 详情页新增 **本机收藏** 与 **页面链接分享**，并补齐登录回跳和深链定位。

## 新增：Wiki 页面收藏

- 详情页右上角新增星标按钮，可收藏 / 取消收藏当前 Wiki 页面，并在页内给出状态提示。
- 收藏按知识库隔离，保存在本机 `localStorage`；刷新或重开应用后仍可恢复。
- Wiki 列表顶部在存在收藏时显示「收藏的 Wiki 页面」入口，点击即可重新打开对应页面。
- 说明：WeKnora 后端目前没有 Wiki 页面收藏接口，因此收藏是**本机持久化**，不会跨设备同步。

## 新增：Wiki 页面分享

- 详情页新增分享按钮：优先调用系统分享面板，不支持时自动复制链接。
- 分享链接格式为 `/kb/:id?tab=wiki&wikiSlug=...`，可直接定位到知识库中指定 Wiki 页面。
- 链接属于**登录后访问**的页面地址：对方打开后仍需登录并具备该知识库的访问权限，不是匿名公开网页发布。
- 兼容 BrowserRouter 与 HashRouter 两种路由模式，并支持从登录页登录后回跳到目标 Wiki 页面。

## Android WebView 说明

- APK 内 WebView 从本地 `file://` 加载页面，本身无法生成网页链接。
- 「设置 → 账号与连接」新增可选的「移动端网页地址」，填写已部署的 Web/PWA 地址（如 `https://weknora.example.com`）后即可分享可访问的指定页面链接。
- 未填写该地址时点击分享会明确提示先在设置中配置，不会生成不可用的本地文件链接。

## 测试与工程

- 新增 `src/utils/wikiPageActions.js` 与 `scripts/test-wiki-page-actions.mjs`，覆盖收藏隔离与持久化、存储异常兜底、链接编码、BrowserRouter / HashRouter 链接拼接等 21 项回归测试。
- 新增中英文双语文案，i18n 校验覆盖 zh / en 各 340 条。
- `npm run check` 全量通过，常规构建与 WebView 构建均通过。
