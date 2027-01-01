/**
 * 会话轮次相关纯函数（不依赖 React / DOM，可被 Node 直接测试）。
 *
 * 背景（2027-01-01 用户反馈 409 another turn is already running）：
 *   WeKnora 后端把「会话里正在生成的这一轮」记为 live run，客户端断开 SSE
 *   并不会停止它。而停止接口 `POST /sessions/{id}/stop` 的后端请求体
 *   `StopSessionRequest.MessageID` 带 binding:"required" —— 不带 message_id 会被拒。
 *   所以客户端在「流刚发起、还没收到 assistant_message_id」时点停止，必须先
 *   从消息列表里找出一条服务端真实 id 兜底，否则 stop 根本发不出去，
 *   后端的 live run 一直占着会话，下一次提问就是 409。
 *
 * 注意本地占位消息的 id 是 `assistant-<timestamp>`（前端自己造的），
 * **不能**拿去当 message_id 调 stop。
 */

/**
 * 找最近一条带有服务端真实 id 的助手消息。
 * @param {Array} messages 消息列表（时间正序）
 * @returns {string|null}
 */
export function pickServerAssistantId(messages) {
  const arr = Array.isArray(messages) ? messages : [];
  for (let i = arr.length - 1; i >= 0; i -= 1) {
    const m = arr[i];
    if (!m || m.role !== 'assistant' || !m.id) continue;
    if (String(m.id).startsWith('assistant-')) continue; // 本地占位 id
    return String(m.id);
  }
  return null;
}
