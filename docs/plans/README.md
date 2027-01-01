# 未完成工作

本页只列尚未完成的事项；完成后删除条目，结论写入对应规格。

## 功能缺口

- 远程桌面（上游 ADR-336：同一账号的 Ait Desktop 经 Hub 协商连接）没有实现。
- 界面多语言没有实现，只有英文；原版随附多种语言。
- libghostty 终端内核默认未启用：它是 `ait-heavy-render` 的 `ghostty` 特性，构建需要 Zig。
- 打开的标签页和评审评论草稿只在内存中，重启后不恢复。分屏布局、当前选中项和输入框草稿会恢复。

## 打包

- macOS 与 Linux 随附 `aitd`，Windows 尚未随附。桌面包还需要签名，macOS 另需公证。

## 浏览器

- 不同 Host 的隧道页面共享 cookie；非回环地址不从 Host 出站。两者都受限于 NSH WebView，
  需要上游提供命名 profile 与代理设置，或调整默认会话策略。

## 语音

- 仅登录 ChatGPT 的 Codex 实时语音依赖 WebRTC，NSH 没有该能力。需要确定替代通道，或保持不可用。

## 工程守卫

- NSH TSX 规范中的红线目前靠评审和 `nsh check`。可以加入静态检查：禁止 React 与 Solid 导入、
  `surface-gate.ts` 以外的材质属性、`theme-bus.ts` 以外的主题写入，以及 Vim 相关标识。
- CI 工作流尚未在 GitHub 上运行过，首个 PR 需要核对 NSH 安装、缓存和各组耗时。
- macOS、Windows、Android、iOS 和 Web 没有自动构建。
