<!-- 发版前请将本文件内容替换为「当版」说明；若留空或删除本文件，CI 会自动回退为 Full Changelog 链接。 -->

# WeKnora Mobile v2.0.1

紧急修复 v2.0.0 引入的 Wiki 详情页崩溃。

## 修复：点开任意 Wiki 页面报「这个页面出错了」

**现象**：v2.0.0 里从分类树或列表点进任意 Wiki 页面详情，整页被错误页替换，提示 `PAGE_TYPE_LABELS is not defined`。

**根因**：v2.0.0 把页面类型标签统一收敛到 `src/utils/wikiBrowse.js` 的 `typeLabel()`，删掉了 `WikiView.jsx` 里的 `PAGE_TYPE_LABELS` 常量，但**详情页顶部那个类型徽标漏改了一处引用**。构建期不会报错——打包器把未定义的大写标识符当作全局变量，只有真正运行到那一行才抛 `ReferenceError`，于是列表页正常、唯独点进详情页就崩。

**修复内容**：
- 详情页类型徽标改用统一的 `typeLabel()`，并保持原有兜底语义：无 `page_type` 时仍显示「页面」
- 全量核查 `WikiView.jsx` 所有全大写标识符引用，确认无第二处同类残留

## 新增：静态守卫，防止同类问题再上线

新增 `scripts/check-undefined-constants.mjs` 并接入 `npm run check`：

- 扫描 `src/` 全部 75 个文件，检查「全大写 + 下划线」常量是否既没 import 也没在本文件定义
- 只检测含下划线的全大写标识符（如 `PAGE_TYPE_LABELS`、`BROWSE_FOLDER`），避开 API、URL、MOF、GET 这类正常出现在文案里的词，误报率低
- 自动跳过注释、字符串字面量与 `obj.CONST` 属性访问
- 带 `--self-test`（7 项）验证守卫自身规则
- **变异检验**：把该处改回 `PAGE_TYPE_LABELS` 后守卫立即报红并定位到行号，证明确实能拦住这类问题

## 需要说明的一点

v2.0.0 的主功能（Wiki 按分类浏览、未分类入口、设置页折叠分组）本身没有问题，本次只修详情页这一处漏改，其余行为不变。
