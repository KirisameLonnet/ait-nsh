# 架构决策分类索引

文档按能力归属分类，每类按编号从新到旧排列。ADR 保存决策背景，不逐篇充当当前使用手册。
当前关系先看[架构概览](../architecture/README.md)及其中的现行规格，操作步骤见[文档入口](../README.md)。

ADR-001 至 ADR-006 是建仓时的基线决策。此后的编号取自引入该 ADR 的 PR 编号，因此不连续。
上游 Ait 的决策在 `vendor/ait/docs/decisions/`，编号与本仓库无关，引用时写“上游 ADR-<编号>”。

本页由 `node scripts/adr.mjs index` 根据各 ADR 的 front matter 生成，只手工维护本段说明；
PR 不提交生成部分，合并到 `ait-nsh` 后由工作流重新生成，其间本页可能落后于目录。
条目后的“修订”“取代”来自其他 ADR 的 `amends` 与 `supersedes`。字段与校验见[文档维护规范](../policy/documentation.md#adr-元数据)。
`node scripts/adr.mjs governs <路径>` 列出约束某个文件或目录的现行 ADR，加 `--all` 包含已取代或撤销的决策。

## 无头客户端核心、协议与传输

- [ADR-002：视图只依赖契约，会话状态与传输归 Rust 无头核心](core/adr-002-inward-contracts-and-headless-core.md)

## 桌面、移动与宿主集成

- [ADR-005：内置浏览器经进程内回环隧道访问远端服务，自动化按 Host 协商](clients/adr-005-loopback-browser-session.md)
- [ADR-001：以 NSH 0.12 为六端客户端底座，`aitd` 保持独立进程](clients/adr-001-nsh-base-and-aitd-process-boundary.md)

## NSH 视图、组件与导航

- [ADR-006：非正文 UI 遵守字量预算与呼吸间距](ui/adr-006-chrome-content-budget.md)
- [ADR-004：组件库经 `src/ui` 统一导出，主题由单一总线原子切换](ui/adr-004-ui-facade-and-theme-bus.md)

## 主题、材质与视觉

- [ADR-003：玻璃材质只用于 Apple 平台的悬浮 Chrome，其余平台用平面](branding/adr-003-platform-surface-gate.md)
