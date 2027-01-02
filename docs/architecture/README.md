# 架构概览

Ait NSH 是 [Ait](https://github.com/ait-app/ait) daemon（`aitd`）的原生客户端。一份 NSH 应用覆盖 macOS、iOS、Windows、Linux、Android 和 Web。
本页说明分层和依赖方向；协议、daemon 行为和领域术语以 `vendor/ait/docs/architecture/` 为准。

各规格描述已确定的约束。标注“未实现”的部分登记在[未完成工作](../plans/README.md)。

## 分层

```text
App.tsx、运行时装配          选择端口实现，注册面板与命令
        │
src/<视图目录>               外壳、侧栏、时间线、输入区、面板、设置
        │
src/contracts  src/ui  src/theme     领域模型与端口、组件出口、主题与材质
        ┆ 端口由装配层接到实现
ext/ait-client-core          会话、同步、队列、问答、终端会话（无头）
        │
ext/ait-wire                 协议类型与编解码

═════════ 进程边界：WebSocket、Unix socket、命名管道、SSH、Hub ═════════

aitd                         由 vendor/ait 构建的独立进程
```

依赖只向下、向内。`ext/ait-desktop-host`、`ait-browser-bridge`、`ait-voice-pcm` 和 `ait-heavy-render`
是平台适配器，依赖核心而互不依赖。

## 边界

| 边界                    | 约束                                                                   | 决策                                                                  |
| ----------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 客户端与 `aitd`         | 独立进程，只经协商过的协议通信；`vendor/ait` 只读                      | [ADR-001](../decisions/clients/adr-001-nsh-base-and-aitd-process-boundary.md) |
| 视图与状态              | 视图只依赖契约；跨连接存活的状态归 `ext/`                              | [ADR-002](../decisions/core/adr-002-inward-contracts-and-headless-core.md)    |
| 视图与平台材质          | 只经 `surface-gate.ts` 分流                                            | [ADR-003](../decisions/branding/adr-003-platform-surface-gate.md)             |
| 视图与组件库、主题      | 只经 `src/ui` 和 `theme-bus.ts`                                        | [ADR-004](../decisions/ui/adr-004-ui-facade-and-theme-bus.md)                 |
| WebView 与远端 Host     | 只有回环地址经隧道，失败时不回退到本机                                 | [ADR-005](../decisions/clients/adr-005-loopback-browser-session.md)           |
| 正文与 Chrome           | 非正文 UI 守字量预算                                                   | [ADR-006](../decisions/ui/adr-006-chrome-content-budget.md)                   |

## 视图目录之间

- 视图目录只经对方的 `index.ts` 使用公开视图，依赖保持单向，不导入内部文件；`src/panels/` 整体算一个目录。
  外壳可以依赖任何视图目录，反向不行。
- 跨目录打开面板用 store 的 `openWorkspaceTarget()`，把内容交给输入区用 `addComposerAttachment()`，
  全局操作注册到命令表。共享的纯类型和端口放 `src/contracts/`，共享的控件放 `src/ui/`。
- 面板以 `PanelRegistration` 登记，外壳只按 `kind` 查找，不认识具体面板。
- `src/contracts/` 从组件库只取类型，不引入运行时代码。

## 规格

- [无头核心](headless-core.md)：`ext/` 的职责、连接、同步、队列与审批、凭据。
- [外壳与表面](ui-and-surfaces.md)：三种布局、材质分流、主题总线、字量预算、侧栏、时间线与输入区。
- [工作台面板](workstation-panels.md)：标签、终端、Diff、编辑器、文件树和记事本。
- [通知卡片与通知中心](notifications.md)：`src/notifications/` 接口、来源注册、卡片行为与持久化边界。
- [浏览器与语音](browser-and-voice.md)：回环隧道、自动化、听写和实时语音。
