# 开发、校验与打包

## 准备

需要 Git、Node.js 24 以上、Rust（版本与 `vendor/ait/rust-toolchain.toml` 一致）和 [NSH](https://github.com/longbridge/nsh) 0.12。
仓库脚本只用 Node 内置模块，不需要 `npm install`。

```bash
git submodule update --init vendor/ait   # 构建 aitd 或查阅上游文档时需要
nsh check                                # 类型、静态 class，并生成 .nsh/types/
nsh run                                  # 启动当前平台的应用
```

如果 NSH 工具链与全局 Rust 分开安装，[`toolchain.mjs`](../../scripts/toolchain.mjs) 会把
`~/.local/share/rustup-nsh/bin` 和 `~/.local/bin` 放到 `PATH` 前面：`node scripts/toolchain.mjs nsh check`。
`verify` 和 npm 脚本已经这样调用。目录不存在时使用现有 `PATH`。

`.nsh/` 是生成目录，不编辑也不提交。

## 终端引擎与 Zig

终端默认使用 libghostty，构建时由 Zig 编译，需要 Zig 0.15.2 或更新的 0.15.x，其他版本不行。
构建脚本在 `ZIG`（设置后只用它）、`PATH` 上的 `zig` 和 `zig-0.15`、Homebrew 的 `zig@0.15` 中
挑选可用的一个，因此 0.15 可以与别的版本并存。首次构建需要联网拉取 Ghostty 源码和 Zig 依赖。

| 目标                            | 终端引擎     | 开发机另需                                   |
| ------------------------------- | ------------ | -------------------------------------------- |
| Linux                           | libghostty   | Zig                                          |
| macOS                           | libghostty   | Zig、Xcode                                   |
| Windows                         | libghostty   | Zig                                          |
| Android `arm64-v8a`、`x86_64`   | libghostty   | Zig、SDK 与 NDK（经 `ANDROID_HOME` 查找）    |
| Android `armeabi-v7a`           | nsh 文本终端 | SDK 与 NDK                                   |
| iOS                             | nsh 文本终端 | Xcode                                        |
| Web                             | nsh 文本终端 | 无                                           |

`nsh check` 和 `nsh test` 会编译本机目标，所以在 Linux、macOS 和 Windows 上开发其他目标也需要 Zig。
目前只有 Linux 实际验证过。

## 修改前

```bash
node scripts/adr.mjs governs src/panels/browser   # 约束该路径的现行 ADR，可传多个路径
```

再按文件类型读 [NSH TSX 规范](../policy/nsh-tsx.md)或 [Rust 规范](../policy/rust.md)。

## 校验

日常只运行受影响的测试：

```bash
node scripts/toolchain.mjs nsh test src/theme/theme.test.tsx
node scripts/toolchain.mjs cargo test --manifest-path ext/Cargo.toml -p ait-wire
```

不要运行不带路径的 `nsh test`：它会扫描整个仓库，连同 `vendor/ait` 的测试一起执行。需要全部界面测试时用 `nsh test src`。
首次运行要编译测试程序，约需数分钟，之后使用缓存。

提交前运行 `npm run verify`（即 `node scripts/verify.mjs`）。行尾空格检查看不到未跟踪的文件，新文件先 `git add` 再运行。
它对比目标分支，只执行受影响的检查：

| 选项                              | 作用                                                                     |
| --------------------------------- | ------------------------------------------------------------------------ |
| `--plan`                          | 只列出将执行的命令                                                       |
| `--group docs`、`rust`、`ui`      | 只运行一组；`docs` 检查文档链接、ADR、代码约定和脚本测试                 |
| `--scope owners`                  | 只检查修改所在的 crate 和相邻测试，默认值                                |
| `--scope closure`                 | 加上依赖它的 crate 和全部界面测试，PR 的 CI 使用                         |
| `--scope all`                     | 全部检查，合并后的 CI 使用                                               |
| `--base <ref>`                    | 对比的基准，默认是与 `origin/ait-nsh` 的合并基点                         |

单项检查：`npm run check:docs`、`npm run check:conventions`、`npm run check:nsh`。

约定检查限制测试中的真实时间等待。现有数量记录在 `scripts/real-time-waits.json`，只能减少；
由虚拟时钟驱动的等待在同一行标注 `// virtual time`。

## aitd

`aitd` 是独立进程，不链接进客户端（[ADR-001](../decisions/clients/adr-001-nsh-base-and-aitd-process-boundary.md)）。

```bash
npm run build:aitd                       # vendor/ait/target/debug/aitd
npm run build:aitd -- --release          # vendor/ait/target/release/aitd
```

daemon 的参数、数据目录和日志见 `vendor/ait/docs/operations/daemon.md`。
开发时使用独立的数据目录，不要与正在使用的 Ait 共用，否则会影响其中的会话。

更新上游时，在 `vendor/ait` 中检出目标提交，再在本仓库提交新的子模块指针，并核对协议变化。
不要在子模块里修改或提交代码。

## 工作树

Ait 创建工作树后执行 `ait.json` 中的 `worktree.setup`：检出子模块，并以写时复制方式克隆已有的 Cargo 产物，减少首次构建时间。
手动创建的工作树可运行 `node scripts/seed-worktree-target.mjs`。失败只影响构建速度，不影响正确性。

## 多端运行与打包

```bash
nsh run --target ios                     # iOS 模拟器
nsh package --target macos
nsh package --target windows --format msix
nsh package --target linux --format appimage
nsh package --target ios --sign <身份>
nsh package --target android --format aab
nsh package --target web
```

- 可用格式与签名参数以 `nsh package --help` 为准。Apple 平台需要 macOS 和 Xcode，Android 需要 SDK 与 NDK。
- 签名身份、证书和密码通过本机钥匙串或 CI 机密提供，不写入仓库。
- 桌面包内置 `aitd` 尚未接入打包流程，见[未完成工作](../plans/README.md)。
- 发布前在真机确认材质分流：Apple 平台显示玻璃或磨砂，其他平台没有模糊。

## 提交与合并

- 提交标题用 Conventional Commits，例如 `fix(composer): keep draft when send fails`。PR 按[模板](../../.github/pull_request_template.md)填写。
- 用户可见的变化写入 [CHANGELOG](../../CHANGELOG.md) 的 Unreleased。
- 持久边界变化需要 ADR，以 PR 编号命名，见[文档维护规范](../policy/documentation.md#adr-门槛)。
  不提交 `docs/decisions/README.md` 的生成部分，合并后由工作流更新。
