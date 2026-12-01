# SiniCloud 项目指南

所有 AI 回复使用中文。

## 文档与回复规范

适用于 AI 新建或修改的所有入库文档，以及 AI 的进度说明、最终答复等回复。

- 精准、简洁，直接说明需求或结论；按复杂度组织内容。
- 仅保留必要的目标、要求、约束、操作和验收信息；实现细节仅在影响理解或执行时说明。
- 删除重复描述、空泛说明、无关背景和不必要的总结；同一规则集中维护，其余位置引用。
- 不擅自扩展需求；未确认且影响实现的事项标记为“待确认”。
- 区分计划、已实现和已验证；交付时说明结果、必要验证及未完成项。

## CHANGELOG 规范

- 遵循 [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) 和[语义化版本 2.0.0](https://semver.org/spec/v2.0.0.html)。
- 同时维护中文版本 `CHANGELOG.zh.md` 和英文版本 `CHANGELOG.md`；两份文件的版本、日期、条目及顺序必须一致，仅语言不同。
- 仅记录对用户或贡献者有意义的变更，不直接复制 Git 提交记录。
- 存在 `Unreleased`（中文为“未发布”）章节时必须置于文件顶部；所有分支的发布说明统一读取从上到下第一个有变更条目的章节，不区分未发布或具体版本，也不要求与包版本匹配。
- 已发布版本按倒序排列，标题格式为 `## 版本号 - YYYY-MM-DD`，日期使用 ISO 8601 格式。
- 按需使用以下分类，省略没有内容的分类：
  - `Added` / `新增`：新增功能。
  - `Changed` / `变更`：现有功能变更。
  - `Deprecated` / `弃用`：即将移除的功能。
  - `Removed` / `移除`：已移除的功能。
  - `Fixed` / `修复`：缺陷修复。
  - `Security` / `安全`：安全漏洞修复。
- 明确标注破坏性变更、弃用和移除项；撤回版本在标题末尾标注 `[YANKED]`，中文版本标注 `[已撤回]`。
- 版本及未发布章节标题使用普通文本，不添加链接；文末不保留版本链接或提交比较链接。

## Git 提交规范

遵循 [Conventional Commits](https://www.conventionalcommits.org/)：

- 格式：`type(scope): subject`，scope 可选，填写实际影响范围。
- type：`feat` / `fix` / `docs` / `style` / `refactor` / `perf` / `test` / `build` / `ci` / `chore` / `revert`。
- subject：中文祈使语气，不加句号，不超过 72 字符。
- body 可选：与标题空一行，说明原因和改动，每行不超过 72 字符。
- 一个逻辑变更对应一个 commit。

## 分支与推送

- 日常开发提交在本地 `main` 分支；推送一律 `git push origin main:refs/heads/dev`，不直接推送远端 `main`。
- 远端 `main` 仅在正式发版（dev 合并回 main，触发 npm Trusted Publisher 发布）时更新。
- 发版准备提交（`chore(release)`）须同时满足：CHANGELOG 日期使用两位月日的 ISO 8601 格式；`package.json` 与 `package-lock.json`（根及 `packages[""]` 两处）版本一致。
- 推送后确认 GitHub Actions「构建与发布」运行结果。
