<!-- 发版前请将本文件内容替换为「当版」说明；若留空或删除本文件，CI 会自动回退为 Full Changelog 链接。 -->

# WeKnora Mobile v2.1.1

修复「提问被 HTTP 409 拒绝（another turn is already running）」及由此产生的误导性诊断。

## 问题

**现象**：提问后整轮得不到回答，诊断卡片给出「响应不是流式 → 请求没走到问答处理器」的结论，并建议检查反向代理。服务端实际返回的是：

```
HTTP 409  {"error":{"code":1005,"message":"another turn is already running in this session"}}
```

**真实原因**：WeKnora 对每个会话维护一个「正在生成的轮次」（live run），同一会话同时只能跑一轮；上一轮还没结束时再提问，后端会直接以 409 拒绝。后端设计上**客户端断开 SSE 不会停止后台这一轮**，所以以下情况都会让会话处于「忙」：

- 上一轮还在生成时又发了新问题；
- 点「停止」时停止请求未真正生效（旧代码在没拿到 `message_id` 时会跳过 stop，且顺序是先断流再发 stop）；
- 离开页面后再回来，本地「生成中」状态已丢失，但服务端那轮可能还在跑。

## 修复内容

### 1. 诊断不再误判（`src/utils/chatDiagnosis.js`）
- 为 **HTTP 409 / code 1005** 增加独立分支：结论明确写「该会话上一轮回答还在生成中（HTTP 409），本次提问没有进入生成阶段」，并给出可操作建议（等它结束，或点「停止」）。
- `describeStreamError` 识别 409 / `another turn is already running`，归类为 `session-busy`，不再把英文原文直接丢给用户。
- `chatStream` 抛出的错误对象现在带上 `status` 与后端 `code`（`src/api/client.js`），判定不再依赖文案匹配。

### 2. 防止重复触发与自动恢复（`src/components/Chat.jsx`）
- 发送前同时检查同步标志 `streamingRef`：极短时间内连按两次发送不会再并发发出两个请求（那样必有一个 409）。
- 「停止」逻辑修正：`lastMessageId` 为空时，从消息列表里找最近一条服务端真实助手消息的 id 兜底（后端 stop 接口 `message_id` 为必填）；并改为**先发 stop、再断开本地流**。
- 收到 409 时的自动恢复：回滚本轮刚插入的占位消息、把问题填回输入框、用上一轮助手消息 id 调停止接口释放会话，并显示明确提示。

### 3. 测试
- `test-chat-diagnosis.mjs`：47 → 58 项（新增 409/1005 分支、文案兜底、`describeStreamError` 归类等）。
- 新增 `test-chat-turn.mjs`（8 项）：锁定「本地占位 id 绝不能当 message_id 调 stop」。
- 两处新逻辑均做了变异检验：还原旧实现后测试立即失败。
- 全链 `npm run check` 通过，WebView 产物构建通过。
