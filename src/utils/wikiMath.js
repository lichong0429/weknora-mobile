/**
 * Wiki 正文的公式分隔符归一化。
 *
 * 背景（2026-12-06 用户反馈「公式没有正常渲染」）：
 *   WeKnora 生成的 wiki 正文混用两种 LaTeX 分隔符 ——
 *     A. `$...$` / `$$...$$`  —— remark-math 原生支持；
 *     B. `\(...\)` / `\[...\]` —— LaTeX 原生写法，**remark-math 不认**，
 *        会原样输出成普通文本。
 *   全库扫描（24 个 wiki 库 / 222 页）实测：16 页用 A，5 页用 `\(...\)`，
 *   3 页用 `\[...\]`。B 类页面在手机上就是"公式变成一串 $ 和反斜杠"。
 *
 * 做法：把 B 类统一改写成 A 类，交给既有的 remark-math + rehype-katex。
 *
 * 三条边界：
 *   1. 代码块（``` … ```）与行内代码（`…`）内的 `\(` 是代码，绝不能改 ——
 *      用占位符先摘出来，处理完再放回。
 *   2. `\[…\]` 也可能是作者用来转义方括号的化学式，例如
 *      `\[Zn(HPO₄)(H₂PO₄)\]`。内容是"纯字面 + Unicode 上下标"时保持原样，
 *      否则会被当成数学排版成斜体、甚至触发 KaTeX 报错。
 *   3. 已经是 `$$…$$` 的内容不会被二次包裹（正则只匹配 B 类反斜杠形式）。
 */

// 代码块 / 行内代码的占位符（私有区字符 + 序号，正常正文不会出现）
const SENTINEL = '\uE000';
// Unicode 上下标字符（₀-₉ ⁻ ⁺ ² ³ ¹ 等）：出现即判定为"字面化学式"而非公式
const SUBSUP_RE = /[\u2070-\u209F\u00B2\u00B3\u00B9]/;

/**
 * @param {string} md 原始 Markdown
 * @returns {string} 分隔符统一为 $ / $$ 的 Markdown
 */
export function normalizeMathDelimiters(md) {
  if (typeof md !== 'string') return '';
  if (!md) return '';

  // 1) 摘出代码块与行内代码
  const chunks = [];
  let out = md.replace(/```[\s\S]*?```|`[^`\n]*`/g, (m) => {
    chunks.push(m);
    return `${SENTINEL}${chunks.length - 1}${SENTINEL}`;
  });

  // 2) \[ … \] → $$ … $$（块级）
  out = out.replace(/\\\[([\s\S]*?)\\\]/g, (m, body) => {
    // 字面化学式：保持原样，由 Markdown 还原成普通方括号文本
    if (SUBSUP_RE.test(body)) return m;
    const tex = String(body).trim();
    if (!tex) return m;
    return `\n$$\n${tex}\n$$\n`;
  });

  // 3) \( … \) → $ … $（行内）
  out = out.replace(/\\\(([\s\S]*?)\\\)/g, (m, body) => {
    const tex = String(body).trim();
    if (!tex) return m;
    return `$${tex}$`;
  });

  // 4) 代码块放回
  out = out.replace(new RegExp(`${SENTINEL}(\\d+)${SENTINEL}`, 'g'),
    (m, i) => chunks[Number(i)] ?? m);

  return out;
}
