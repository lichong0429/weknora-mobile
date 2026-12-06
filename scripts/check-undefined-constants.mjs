/**
 * 静态守卫：组件里引用了「全大写 + 下划线」形式的常量，但它既没 import 也没在本文件定义。
 *
 * 背景（2026-12-06 v2.0.0 线上事故）：
 *   改造 WikiView 时删掉了 `PAGE_TYPE_LABELS` 常量、改用统一的 `typeLabel()`，
 *   但**详情页漏改了一处引用**。构建完全通过 —— Rollup 把未定义的大写标识符
 *   当成全局变量，不报错；直到用户点进 Wiki 详情页才抛
 *   `ReferenceError: PAGE_TYPE_LABELS is not defined`，整页白屏。
 *
 * 只检查「含至少一个下划线的全大写标识符」（如 PAGE_TYPE_LABELS / BROWSE_FOLDER），
 * 因为这类几乎总是模块级常量；同时能避开 API、URL、MOF、GET、F12 这类
 * 正常出现在文案与 JSX 文本里的全大写词，误报率低。
 *
 * 运行：node scripts/check-undefined-constants.mjs
 * 加 --self-test：跑内置自检，证明本脚本真能抓到该模式
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'src');

const NAME_RE = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g;

/** 去掉注释与普通字符串字面量，保留模板字符串（其中的 ${} 仍是真引用）。 */
function strip(code) {
  let out = '';
  let i = 0;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    const next = code[i + 1];
    if (c === '/' && next === '/') {
      while (i < n && code[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (c === "'" || c === '"') {
      const quote = c;
      i += 1;
      while (i < n) {
        if (code[i] === '\\') { i += 2; continue; }
        if (code[i] === quote) { i += 1; break; }
        i += 1;
      }
      out += ' ';
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/**
 * 收集本文件「可用」的常量名：import 进来的 + 本地声明的。
 *
 * import 从句必须从**原始代码**提取：strip() 会把 `from './x.js'` 的引号一起去掉，
 * 若在 strip 后的代码上匹配 `from\s+['"]` 会永远失败，已导入的常量全被误报。
 */
function collectKnown(rawCode, code) {
  const known = new Set();

  // import { A, B as C } / import D from（在 rawCode 上匹配，引号还在）
  for (const m of rawCode.matchAll(/import\s+([\s\S]*?)\s+from\s*['"]/g)) {
    const clause = m[1];
    const braces = clause.match(/\{([\s\S]*?)\}/);
    if (braces) {
      for (const part of braces[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop()?.trim();
        if (name) known.add(name);
      }
    }
    const def = clause.match(/^\s*([A-Za-z_$][\w$]*)/);
    if (def) known.add(def[1]);
    const ns = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
    if (ns) known.add(ns[1]);
  }

  // const/let/var NAME
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Z][A-Z0-9_]*)\b/g)) {
    known.add(m[1]);
  }
  // 解构：const { A, B } = ...
  for (const m of code.matchAll(/\b(?:const|let|var)\s*\{([\s\S]*?)\}\s*=/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(':').pop()?.trim().split(/\s*=/)[0]?.trim();
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) known.add(name);
    }
  }
  // function/class NAME
  for (const m of code.matchAll(/\b(?:function|class)\s+([A-Z][A-Z0-9_]*)\b/g)) {
    known.add(m[1]);
  }
  // 对象键 / 解构键 NAME:（当作"出现过"，避免把键名误报）
  for (const m of code.matchAll(/\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\s*:/g)) {
    known.add(m[1]);
  }
  // 属性访问 obj.NAME 不算本文件依赖的常量，跳过
  return known;
}

function scanFile(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const code = strip(raw);
  const known = collectKnown(raw, code);

  // 只检查「不是属性访问」的出现位置：前面不能是 '.' 或 '?.'
  const used = new Map();
  for (const m of code.matchAll(NAME_RE)) {
    const name = m[1];
    const before = code.slice(Math.max(0, m.index - 3), m.index);
    if (/\.\s*$/.test(before) || /\?\.\s*$/.test(before)) continue;
    if (!used.has(name)) used.set(name, code.slice(0, m.index).split('\n').length);
  }

  const missing = [...used.entries()]
    .filter(([name]) => !known.has(name))
    .map(([name, line]) => ({ name, line }));

  return { file, missing };
}

function listFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, acc);
    else if (/\.(jsx?|mjs)$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

// ---------------------------------------------------------------- self-test
if (process.argv.includes('--self-test')) {
  let ok = 0;
  const bad = [];
  const check = (name, cond) => (cond ? ok++ : bad.push(name));

  // 复现本次事故：定义被删，但仍有引用
  const broken = 'const A = 1;\nfunction f() { return PAGE_TYPE_LABELS[x]; }';
  const brokenCode = strip(broken);
  const brokenKnown = collectKnown(broken, brokenCode);
  const brokenUsed = [...brokenCode.matchAll(NAME_RE)].map((m) => m[1]);
  check('能识别未定义的大写下划线常量',
    brokenUsed.includes('PAGE_TYPE_LABELS') && !brokenKnown.has('PAGE_TYPE_LABELS'));

  // 已 import 的不该报
  const goodImport = "import { BROWSE_FOLDER } from './x.js';\nconst a = BROWSE_FOLDER;";
  check('import 进来的不报', collectKnown(goodImport, strip(goodImport)).has('BROWSE_FOLDER'));

  // 本地 const 定义的不该报
  const goodDef = 'const PAGE_SIZE = 20;\nconst a = PAGE_SIZE;';
  check('本地定义的常量不报', collectKnown(goodDef, strip(goodDef)).has('PAGE_SIZE'));

  // 文案里的全大写词不该报
  const textOnly = 'const s = "GET /api/v1 F12 PAGE_TYPE_LABELS";';
  const textCode = strip(textOnly);
  check('字符串里的词不算引用', ![...textCode.matchAll(NAME_RE)].some((m) => m[1] === 'PAGE_TYPE_LABELS'));

  // 注释里的也不该报
  const commentOnly = '// PAGE_TYPE_LABELS 已删除\nconst a = 1;';
  check('注释里的词不算引用', ![...strip(commentOnly).matchAll(NAME_RE)].some((m) => m[1] === 'PAGE_TYPE_LABELS'));

  // 属性访问不该报
  const propAccess = 'const x = obj.PAGE_TYPE_LABELS;';
  const propCode = strip(propAccess);
  const propHit = [...propCode.matchAll(NAME_RE)].filter((m) => {
    const before = propCode.slice(Math.max(0, m.index - 3), m.index);
    return !/(\.|\?\.)\s*$/.test(before);
  });
  check('属性访问不算引用', propHit.length === 0);

  // 没有下划线的全大写（API/MOF/F12）不在检测范围
  const noUnder = 'const s = API + MOF + F12;';
  check('无下划线全大写不检测', [...strip(noUnder).matchAll(NAME_RE)].length === 0);

  if (bad.length) {
    console.log('自检未通过：');
    bad.forEach((b) => console.log('  ✗ ' + b));
    process.exit(1);
  }
  console.log(`自检全部通过（${ok} 项）`);
  process.exit(0);
}

// ---------------------------------------------------------------- main
const files = listFiles(SRC).filter((f) => !/\.test\.|__tests__/.test(f));
console.log('扫描文件数:', files.length);

const problems = [];
for (const file of files) {
  const { missing } = scanFile(file);
  if (missing.length) problems.push({ file, missing });
}

console.log('='.repeat(66));
if (!problems.length) {
  console.log('未发现「引用未定义常量」的候选 ✓');
} else {
  for (const { file, missing } of problems) {
    console.log('可疑文件:', path.relative(path.join(HERE, '..'), file));
    for (const { name, line } of missing) {
      console.log('  ' + 'L' + String(line).padEnd(5) + ' ' + name);
    }
    console.log();
  }
}
console.log('='.repeat(66));
if (problems.length) {
  console.log(`结果: ${problems.length} 个文件需修复`);
  process.exit(1);
}
console.log('结果: PASS');
