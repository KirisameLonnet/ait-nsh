# Ait NSH

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="resources/brand/logo-dark.svg" />
  <img src="resources/brand/logo.svg" alt="Ait logo" width="96" height="96" />
</picture>

**用原生界面重写的 Ait 客户端：在一处查看和指挥多台主机上的编程 Agent。**

简体中文 · [English](README.en.md)

Ait NSH 用 [nsh](https://github.com/longbridge/nsh) 0.12 重写了 [Ait](https://github.com/ait-app/ait) 的客户端。界面用 TSX 编写、以原生控件渲染，不使用 Electron 或 React Native，同一套代码面向 macOS、iOS、Windows、Linux、Android 和 Web。

功能和结构按原版 Ait 一一对应，唯一有意省略的是编辑器的 Vim 键位。后台服务 `aitd` 原样来自上游（子模块 `vendor/ait`），因此连接的是同样的主机、Hub 和账号。

> 这是一个开发中的独立项目，不是 Ait 官方发行版。目前没有可下载的安装包，需要从源码构建。

## 核心能力

- **多主机**：按地址或 SSH 连接主机，桌面端可运行本机的 `aitd`；也可登录 Ait 账号，经 Hub 接入远程主机。
- **对话与审批**：查看 Agent 时间线，发送、排队或打断消息，处理权限、计划和提问，管理子 Agent，回退与导出会话。
- **工作台**：项目与 Git worktree、终端、Diff 审查、Git 操作与 Pull Request、代码编辑器、文件树、记事本、内置浏览器（可经隧道打开远端 `localhost`）。
- **自动化与管理**：任务看板、定时任务、Workspace Bot、用量统计，以及 Provider、Skills 和主机设置。
- **语音**：听写和实时语音（尚未在各平台实机验证）。

支持哪些编程 Agent、跨主机编排如何工作，由 `aitd` 决定，见[上游说明](https://github.com/ait-app/ait#readme)。

仍在进行中：

- 分享与协作
- 默认启用 libghostty 终端（目前是可选特性，默认使用 nsh 自带终端）
- 桌面集成：系统通知、`ait://` 深链接、托盘
- 远程桌面（未开始）
- 九种界面语言（未开始，目前只有英文）

## 与原版客户端的不同

- **原生界面**：由各系统的原生控件渲染。
- **平台材质**：新版 macOS / iOS（26 起）的悬浮控件使用 Liquid Glass，旧版使用磨砂材质，其他平台是带细边框的平面。
- **分开设计的布局**：手机用抽屉和底部弹层，桌面用分屏工作区，平板介于两者之间。
- **配色**：内置多套配色，可导入主题，并在支持的系统上跟随系统强调色。

## 平台状态

| 平台    | 状态                                                  |
| ------- | ----------------------------------------------------- |
| Linux   | 桌面端经过端到端测试（连接本机真实的 `aitd`），开发中 |
| macOS   | 共用代码，未做实机验证                                |
| Windows | 共用代码，未做实机验证                                |
| iOS     | 共用代码，未做实机验证                                |
| Android | 共用代码，未做实机验证                                |
| Web     | 共用代码，未做实机验证                                |

端到端测试不调用真实的模型服务，账号与 Hub 链路用本地模拟服务测试。

## 开始使用

### 1. 取得源码

```bash
git clone --recurse-submodules https://github.com/KirisameLonnet/ait-nsh.git
cd ait-nsh
```

### 2. 准备工具链

**Nix**（macOS / Linux）：运行 `nix develop`，或安装 direnv 后执行一次 `direnv allow`。环境提供 nsh 0.12.0 和 Rust。

**手动安装**：

- Git 和 Node.js 24 以上
- Rust，版本见 `vendor/ait/rust-toolchain.toml`（构建 `aitd` 需要 rustup 或同版本工具链）
- [nsh](https://github.com/longbridge/nsh/releases) 0.12
- Linux 另需 ALSA 开发包（如 `libasound2-dev`）；内置浏览器需要 WebKitGTK

仓库脚本只用 Node 内置模块，运行应用不需要 `npm install`。

### 3. 构建 `aitd`（可选）

应用包不带 `aitd`。从仓库运行调试构建时，若 `resources/bin/aitd` 存在，客户端会管理它；否则只连接已在运行的 daemon。

```bash
npm run build:aitd -- --release   # 输出到 resources/bin/aitd
```

### 4. 运行客户端

```bash
nsh run                           # 当前系统的桌面端
```

`nsh run --target ios`、`android` 或 `web` 可运行其他目标（未验证，见上表）。

要连接单独运行的 daemon，可另开一个终端：

```bash
./resources/bin/aitd run --data-dir ~/.ait-nsh-dev --listen 127.0.0.1:7317
```

然后在客户端选择 **Add host**，填写端口 `7317`，密码是 `~/.ait-nsh-dev/local-api.token` 的内容。独立的数据目录和端口可避免影响正在使用的 Ait。

### 打包

```bash
nsh package --target linux --format appimage
nsh package --target macos
```

其他目标与签名参数见 `nsh package --help` 和[开发、校验与打包](docs/operations/development.md)。

## 开发

| 路径         | 内容                                            |
| ------------ | ----------------------------------------------- |
| `App.tsx`    | 应用入口                                        |
| `src/`       | 界面、主题和端口定义                            |
| `ext/`       | 客户端的 Rust 模块：协议、会话、本机能力与渲染  |
| `e2e/`       | 端到端测试                                      |
| `scripts/`   | 校验、构建与测试脚本                            |
| `vendor/ait` | 上游 Ait（只读子模块），`aitd` 从这里构建       |

```bash
npm run verify                                          # 按改动运行格式、lint、测试和文档检查
node scripts/toolchain.mjs nsh check                    # 类型检查
node scripts/toolchain.mjs nsh test src/theme/theme.test.tsx
node scripts/e2e.mjs shell                              # 一组端到端测试
```

端到端测试在 Linux 上运行，需要先执行 `npm run build:aitd`（调试构建即可）。不要运行不带路径的 `nsh test`，它会连同 `vendor/ait` 的测试一起执行。

参与开发请先读[仓库约定](AGENTS.md)。

## 文档

- [文档索引](docs/README.md)
- [架构概览](docs/architecture/README.md)
- [开发、校验与打包](docs/operations/development.md)
- 协议、`aitd`、Hub 服务与私有化部署：见[上游 Ait](https://github.com/ait-app/ait)

## 许可证与致谢

本项目采用 [Apache License 2.0](LICENSE)，来源与署名见 [NOTICE](NOTICE)。

代码和图标部分来自 [Ait](https://github.com/ait-app/ait)。上游同样采用 [Apache License 2.0](https://github.com/ait-app/ait/blob/main/LICENSE)，其客户端最初基于 [Paseo](https://github.com/ait-app/ait/blob/main/paseo/README.md)。

感谢 [nsh](https://github.com/longbridge/nsh)、[shadcn-nsh](https://github.com/aningdev/shadcn-nsh)、[nsh-shadcn](https://github.com/caoxing9/nsh-shadcn)、[tyray-nsh-ui](https://github.com/TyrayLabs/tyray-nsh-ui) 和 [libghostty](https://github.com/ghostty-org/ghostty)。第三方代码保留各自的许可证与版权声明。
