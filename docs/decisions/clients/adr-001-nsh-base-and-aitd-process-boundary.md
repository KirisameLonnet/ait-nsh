---
id: ADR-001
status: accepted
date: 2026-12-31
paths:
  - App.tsx
  - nsh.json
  - nsh.lock
  - vendor/ait
  - scripts/build-aitd.sh
---

# ADR-001：以 NSH 0.12 为六端客户端底座，`aitd` 保持独立进程

## 背景

上游客户端由 Electron 桌面端和 React Native 移动端组成，两套视图各自维护，且依赖浏览器运行时。
NSH 0.12 用一份 TSX 和 Rust 模块驱动 macOS、iOS、Windows、Linux、Android 和 Web 的原生视图。
daemon（`aitd`）的协议、存储和 Provider 仍由上游持续演进，本仓库不维护它的分支。

## 决策

1. 本仓库只包含 NSH 客户端：根目录是应用，`src/` 是视图，`ext/` 是客户端 Rust 模块。
   六端共用一份实现，平台差异通过能力判断和受控入口表达，不为单个平台另建应用。
2. 上游以 Git 子模块挂载在 `vendor/ait`，锁定提交，只读。协议和行为以该提交为准；
   需要修改 daemon 时向上游提交，再更新子模块指针。
3. `aitd` 始终是独立进程。客户端不链接 `vendor/ait` 的任何 crate，也不直接读写 daemon 的数据库，只通过已协商的协议通信。
   桌面端可以启动、保活和停止本机 `aitd`；移动端和 Web 只连接已有的 daemon。
4. 桌面包需要内置 `aitd` 时，由 `scripts/build-aitd.sh` 从子模块构建可执行文件，作为独立文件随包分发。
5. 客户端与 daemon 分别升级，兼容性由握手时的能力协商判断，不比较版本号，也不假定两者来自同一次构建。

## 后果

- 上游更新是一次子模块指针变更，不产生合并冲突；协议变化需要在客户端对应的编解码层跟进。
- 客户端崩溃不影响运行中的 Agent，daemon 崩溃时客户端能显示状态并重连。
- 新检出需要初始化子模块才能构建 `aitd` 或查阅上游文档；只做视图开发不依赖它。
- NSH 尚不提供的能力（例如 WebView 代理）成为客户端的实际限制，需要在规格中写明，不能照搬 Electron 方案。
