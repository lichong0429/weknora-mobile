/**
 * 公式分隔符归一化的回归测试。
 *
 * 钉死 2026-12-06 实测事实：WeKnora wiki 正文混用两种 LaTeX 分隔符，
 * remark-math 只认 `$`/`$$`，`\(...\)` 与 `\[...\]` 会原样显示成文本。
 * 全库 222 页中 5 页用 \(...\)、3 页用 \[...\]。
 *
 * 运行：node scripts/test-wiki-math.mjs
 */
import { normalizeMathDelimiters } from '../src/utils/wikiMath.js';

let pass = 0;
const fails = [];
function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass += 1;
  else fails.push(`${name}\n     实际 ${a}\n     期望 ${e}`);
}
function ok(name, cond, extra) {
  if (cond) pass += 1;
  else fails.push(name + (extra ? `  → ${extra}` : ''));
}

console.log('=== 1. 行内公式 \\(...\\) → $...$ ===');
eq('单个符号', normalizeMathDelimiters('温度 \\(T\\) 升高'), '温度 $T$ 升高');
eq('带上下标', normalizeMathDelimiters('玻璃化温度 \\(T_g\\) 与 \\(T_m\\)'),
  '玻璃化温度 $T_g$ 与 $T_m$');
eq('含比较符', normalizeMathDelimiters('当 \\(T_m>T_d\\) 时'), '当 $T_m>T_d$ 时');
eq('含反斜杠命令', normalizeMathDelimiters('取值 \\(\\mu_{j}\\) 处'), '取值 $\\mu_{j}$ 处');
eq('多个同行', normalizeMathDelimiters('\\(a\\) 和 \\(b\\)'), '$a$ 和 $b$');

console.log('=== 2. 块公式 \\[...\\] → $$...$$ ===');
{
  const src = '前文\n\\[\nP = S \\times D\n\\]\n后文';
  const out = normalizeMathDelimiters(src);
  ok('转为 $$ 块', out.includes('$$') && out.includes('P = S \\times D'));
  ok('不再有 \\[', !out.includes('\\['));
  ok('前后文保留', out.includes('前文') && out.includes('后文'));
}
{
  // 块公式输出带换行（$$ 单独成行更符合 Markdown 解析），断言只校验结构
  const o = normalizeMathDelimiters('\\[E = mc^2\\]');
  ok('单行块公式转为 $$ 块', o.includes('$$') && o.includes('E = mc^2'));
}

console.log('=== 3. 化学式不该被当公式（含 Unicode 上下标）===');
{
  const chem = '[产物](x) 即 \\[Zn(HPO₄)(H₂PO₄)\\] 结构';
  const out = normalizeMathDelimiters(chem);
  ok('保持 \\[ 原样（交给 Markdown 还原方括号）', out.includes('\\[Zn(HPO₄)(H₂PO₄)\\]'));
  ok('不生成 $$', !out.includes('$$'));
}

console.log('=== 4. 代码块与行内代码必须原样保留 ===');
{
  const src = '示例：\n```js\nconst re = /\\(x\\)/;\n```\n以及 `\\(y\\)` 这段';
  const out = normalizeMathDelimiters(src);
  ok('代码块内 \\( 未改', out.includes('const re = /\\(x\\)/;'));
  ok('行内代码 \\( 未改', out.includes('`\\(y\\)`'));
}
{
  // 代码块外的公式仍要被转换（证明占位符只保护代码）
  const src = '前 \\(a\\) 后\n```\n\\(keep\\)\n```\n尾 \\(b\\)';
  const out = normalizeMathDelimiters(src);
  ok('块外转换 a', out.includes('$a$'));
  ok('块内保留 keep', out.includes('\\(keep\\)'));
  ok('块外转换 b', out.includes('$b$'));
}

console.log('=== 5. 幂等与边界 ===');
{
  const once = normalizeMathDelimiters('值 \\(T_m\\)');
  const twice = normalizeMathDelimiters(once);
  eq('二次处理结果不变', twice, once);
}
eq('已有 $$ 不被二次包裹', normalizeMathDelimiters('$$x$$'), '$$x$$');
eq('已有 $...$ 不变', normalizeMathDelimiters('$x$'), '$x$');
eq('空输入', normalizeMathDelimiters(''), '');
eq('null 输入', normalizeMathDelimiters(null), '');
eq('undefined 输入', normalizeMathDelimiters(undefined), '');
eq('非字符串输入', normalizeMathDelimiters(123), '');
{
  const plain = '# 标题\n\n普通段落，没有任何公式。';
  eq('无公式内容完全不变', normalizeMathDelimiters(plain), plain);
}
{
  // 空公式体不应被改写
  eq('空 \\(\\) 保持原样', normalizeMathDelimiters('a \\(\\) b'), 'a \\(\\) b');
  eq('空 \\[\\] 保持原样', normalizeMathDelimiters('a \\[\\] b').includes('\\[\\]'), true);
}

console.log('=== 6. 真实页面片段（【分子间相互作用】· \(T_g\) / \[...\]）===');
{
  const real = '软化温度 \\(T_g\\) 由下式给出：\n\\[\n\\mu_{j,S}(T,p)=\\mu_{j,L}(T,p)\n\\]\n其中 \\(T\\) 为温度。';
  const out = normalizeMathDelimiters(real);
  ok('行内 Tg 转换', out.includes('$T_g$'));
  ok('块公式转换', out.includes('$$') && out.includes('\\mu_{j,S}(T,p)=\\mu_{j,L}(T,p)'));
  ok('行内 T 转换', out.includes('$T$'));
  ok('无残留 \\(', !out.includes('\\('));
  ok('无残留 \\[', !out.includes('\\['));
}

console.log();
if (fails.length) {
  console.log(`未通过 ${fails.length} 项：`);
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log(`全部通过（${pass} 项）`);
