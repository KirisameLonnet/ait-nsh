# Ait NSH 文档

按任务进入。相同内容只维护一份，其他位置链接到它。

## 理解系统

- [架构概览](architecture/README.md)：分层、依赖方向和进程边界。
- [无头核心](architecture/headless-core.md)：连接、同步、队列、审批与本机 daemon。
- [外壳与表面](architecture/ui-and-surfaces.md)：布局、材质、主题、侧栏、时间线与输入区。
- [工作台面板](architecture/workstation-panels.md)：标签、终端、Diff、编辑器、文件与记事本。
- [浏览器与语音](architecture/browser-and-voice.md)：回环隧道、自动化和音频。

## 修改代码

- [仓库约定](../AGENTS.md)：开工前先读。
- [NSH TSX 规范](policy/nsh-tsx.md)：修改 `App.tsx` 和 `src/` 前必读。
- [界面尺寸、边距与动效规格](policy/ui-design-spec.md)：手机与桌面分档尺寸、间距与动效参数。
- [Rust 规范](policy/rust.md)：修改 `ext/` 前必读。
- [开发、校验与打包](operations/development.md)：环境、测试、`aitd` 构建和多端打包。

## 决策与计划

- [架构决策](decisions/README.md)：为什么这样设计，按能力分类。
- [未完成工作](plans/README.md)：已知缺口与后续事项。
- [文档维护规范](policy/documentation.md)：文档放在哪里，何时需要 ADR。
- [验证报告](reports/README.md)：验证证据的存放位置。

协议、daemon 行为和领域术语以上游为准，见子模块中的 `vendor/ait/docs/README.md`。
