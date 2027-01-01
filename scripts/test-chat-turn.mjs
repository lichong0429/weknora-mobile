/**
 * 轮次辅助函数的回归测试（纯逻辑，不联网）。
 *
 * 锁死 409 修复里的一条关键规则：
 *   stop 必须带服务端真实 message_id，而本地占位消息的 id 形如
 *   `assistant-<timestamp>` —— 绝不能拿去调停止接口（后端 binding:"required" 会拒，
 *   且就算不拒也停不掉那一轮）。
 *
 * 运行：node scripts/test-chat-turn.mjs
 */
import { pickServerAssistantId } from '../src/utils/chatTurn.js';

let pass = 0;
const fails = [];
function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass += 1;
  else fails.push(`${name}  实际 ${a} / 期望 ${e}`);
}

// 服务端消息（id 为 uuid）
const serverAssistant = { id: 'e4c84331-1111-2222-3333-444455556666', role: 'assistant', content: 'hi' };
const serverAssistant2 = { id: '31811d7b-aaaa-bbbb-cccc-ddddeeeeffff', role: 'assistant', content: 'hi2' };
const userMsg = { id: 'c2842f19-0000-1111-2222-333344445555', role: 'user', content: 'q' };
// 本地占位（发出的同时在 setMessages 里插入）
const localAssistant = { id: 'assistant-1735689600000', role: 'assistant', content: '', isStream: true };

eq('空列表 → null', pickServerAssistantId([]), null);
eq('null → null', pickServerAssistantId(null), null);
eq('只有用户消息 → null', pickServerAssistantId([userMsg]), null);
eq('只有本地占位 → null（绝不能拿 assistant- 前缀当 message_id）',
  pickServerAssistantId([userMsg, localAssistant]), null);
eq('取最近一条服务端 assistant',
  pickServerAssistantId([serverAssistant, userMsg, serverAssistant2]), serverAssistant2.id);
eq('服务端 assistant 之后的本地占位被跳过',
  pickServerAssistantId([serverAssistant, localAssistant]), serverAssistant.id);
eq('跳过不完整消息（缺 id）', pickServerAssistantId([{ role: 'assistant' }]), null);
eq('字符串前缀恰好是 assistant 但非占位（如 assistant 开头的 uuid）也跳过，防误用',
  pickServerAssistantId([{ id: 'assistant-abc', role: 'assistant' }]), null);

if (fails.length) {
  console.log(`未通过 ${fails.length} 项：`);
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log(`全部通过（${pass} 项）`);
