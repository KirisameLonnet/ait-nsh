# 外壳与表面

目标是保留上游 Ait 的全部能力，同时比它更安静：文字密度留给对话正文和代码，其余界面只露出当下需要的内容。
写法规则见 [NSH TSX 规范](../policy/nsh-tsx.md)，手机与桌面分档尺寸及动效见[界面尺寸、边距与动效规格](../policy/ui-design-spec.md)，本页说明布局和行为约束。
视图目前运行在内存模拟上，依赖 Host 的行为尚未验证，见[未完成工作](../plans/README.md)。

## 三种布局

宽度类别取自 `horizontalSizeClass()`（600pt 为界），与是否为桌面平台共同决定布局。窗口缩放时在布局间切换，不丢失标签和草稿。

- **桌面宽屏**：侧栏、中心分屏工作区，加右侧 Explorer 与底部面板。系统标题栏隐藏，
  顶部为 macOS 红绿灯和 Windows 窗口按钮留位。专注模式隐藏侧栏。
- **平板**：侧栏、单组标签和可折叠的 Explorer。不提供多级分屏，避免触控下的细小拖拽区。
- **紧凑**：抽屉式侧栏、单个会话和底部弹层。子 Agent 与单文件预览以弹层叠在会话上，关闭即回到原位。
  Android 返回键依次关闭对话框、弹层或抽屉，最后才返回上一页。

分屏布局按 `(serverId, workspaceId)` 保存（**未实现**：目前只在内存中按 `workspaceId` 保留，重启后丢失）。
store 决定打开了哪些面板，布局只记录它们的位置，因此恢复布局不会重新打开已关闭的面板。

## 材质分流

| 平台                             | 悬浮 Chrome                | 正文、代码、终端 | 圆角     |
| -------------------------------- | -------------------------- | ---------------- | -------- |
| macOS 26+、iOS 26+               | 系统液态玻璃               | 不透明           | 连续曲率 |
| 更早的 macOS、iOS                | 系统磨砂材质               | 不透明           | 连续曲率 |
| Windows、Linux、Android、Web     | 不透明平面加 1px 边框      | 不透明           | 圆弧     |

- 唯一判断处是 [`surface-gate.ts`](../../src/theme/surface-gate.ts)，理由见 [ADR-003](../decisions/branding/adr-003-platform-surface-gate.md)。
- 组件库弹层的材质由同一模块在编译主题时覆写，导入的主题不能重新启用玻璃。
- `enablesScrollRefraction` 为真时（仅 Apple），滚动区占满高度，顶栏和输入区悬浮其上；
  内容的上下内边距必须等于两者高度加余量，否则首尾消息会被遮住。
  为假时，顶栏、滚动区和输入区纵向排列，互不重叠。

## 主题总线

- [`theme-bus.ts`](../../src/theme/theme-bus.ts) 是唯一写入口，决策见 [ADR-004](../decisions/ui/adr-004-ui-facade-and-theme-bus.md)。
- 接受 shadcn registry、tweakcn 和 NSH 的 JSON。颜色由 NSH 解析，支持 hex、`rgb()`、`hsl()` 和 `oklch()`。
- `shadcn-nsh` 编译主题时会丢弃 `syntax`，总线在提交前补回；绕过总线会使代码高亮停留在旧主题。
- 外观（跟随系统、浅色、深色）与主题是两个独立设置。
- 调色盘提供 `System` 选项（仅在平台 `accentColor()` 有值时显示）：灰阶、状态色和 hover `accent` 保持默认配色，仅将 `primary`、`ring`、`primary-ink` 跟随系统强调色（`primary-foreground` 在白色对比度 ≥ 3:1 时取白，否则取黑；强调色只用于主按钮、开关打开态、焦点环/勾选/进度，菜单、列表、选择器的悬停与选中用前景色的半透明叠加且文字颜色不变；`primary-ink` 在当前底色不足 4.5:1 时仅调整 HSL 明度以保持色相）。macOS 上未选过配色时默认 `System`；其余平台默认 `Ait Quiet Default`；已有选择绝不被升级覆盖。
- **macOS 与 iOS 声明式强调色**：
  - 颜色来源为原版默认主题 `vendor/ait/apps/mobile/src/styles/theme.ts` 的 `lightSemanticColors.accent`（浅色 `#20744A`，白字对比度 5.74:1）和 `paseoDarkColors.accentBright`（深色 `#7CCBA0`，黑字对比度 10.91:1、深底 `#111113` 对比度 9.80:1）；未采用应用图标的橙色（`#EF4B2C` / `#FF704D`）。
  - macOS 在用户将系统强调色设为“多色”时采用 App 声明的 `NSAccentColorName=AccentColor`（`macos/Assets.xcassets/AccentColor.colorset`），用户指定具体颜色时系统覆盖之。NSH 0.12 不编译 `macos/Assets.xcassets`，需在 `nsh package --target macos` 后于 macOS 上运行 [`scripts/macos-accent-postpackage.mjs`](../../scripts/macos-accent-postpackage.mjs) 编译 `Assets.car` 并保留原 entitlements 重新签名（若已存在 Icon Composer `Assets.car`，须一并传入 `.icon` 编译）。
  - 用户选择非 `System` 配色时，App 内部可控制的组件（按钮、开关 `accentColor`、输入框 `caretColor` / `selectionColor`、可选中文本 `selection:bg-primary/25`）随当前配色更新；由操作系统绘制的部分（例如 macOS 输入法候选提示）仍保持打包时声明的 `AccentColor`，这是系统限制（不使用私有 `AppleAccentColor` 偏好绕过）。
  - iOS 通过 `ios/Assets.xcassets/AccentColor.colorset` 与 `ios.infoPlist.NSAccentColorName` 声明同一强调色（NSH 0.12 打包时自动编译）。Android（NSH 0.12 读取系统动态色）和 Windows 在 NSH 0.12 中无打包期强调色覆盖接口。

## 非正文 UI 字量预算与呼吸间距

原版被批评“满屏都是字”，根源在侧栏、Composer 底栏、状态栏、面板工具栏和状态胶囊，不在对话正文。
这是架构约束，决策见 [ADR-006](../decisions/ui/adr-006-chrome-content-budget.md)，
具体字数与间距见[规范](../policy/nsh-tsx.md#非正文-ui-字量预算与呼吸间距铁律)。各处的默认形态：

- **侧栏**：单行标题，元数据渐进披露。
- **Composer**：短占位符，图标与上下文圆环，不用长文本说明。
- **状态栏**：Host 与分支，不重复 Composer 或侧栏已有的指标；其余进入 Popover。
- **面板工具栏**：图标按钮加留白，不用嵌套卡片和多层边框分区。

新增常驻文字前先回答：不显示它，用户会做错什么？答不出就放进披露层。审批、警告和破坏性确认不受预算压缩。

## 侧栏

- 可按项目或状态分组。状态顺序是需要输入、失败、待查看、运行中、完成；置顶项单独成组。
- 折叠项目的状态点取组内优先级最高者，运行中高于待查看，使折叠后仍能看到正在工作的 Agent。
- 归档会检查未提交和未推送的改动并要求确认；操作失败时把条目放回原位。
- 已归档的工作区能否恢复由 Host 判断；Host 版本过旧时提示升级，不显示无效的恢复按钮。

## 时间线

- 历史（`tail`）与当前轮次（`head`）分开：流式更新只影响 `head`，历史按页向上加载。
- 用户在底部时跟随新内容；向上滚动即停止跟随，直到主动回到底部。
- 同一轮的多段思考合并为一块，默认收起。
- 工具默认按组折叠成一行摘要；已由审批卡承接的调用不再重复出现。桌面原地展开，紧凑布局进入弹层。
- 回退（Rewind）可选对话、文件或两者，由 Provider 能力决定；回退后原提示词填回输入框。

## 输入区

- `@` 补全文件，由 Host 查询并防抖；`/` 合并客户端命令与 Host 提供的命令。
- 草稿按 Agent 或草稿标签保存，切换标签不丢失。
- 首条消息成功提交后草稿标签才成为 Agent；失败时保留草稿。
- 模型、模式和思考档位的可选项都来自 Provider 能力，不在客户端写死。紧凑布局收进一个弹层。
- 子 Agent 汇总为输入区上方的一枚胶囊，点开后列出并操作。停止需要确认，归档运行中的子 Agent 先警告。

## 设置

- 分为应用设置与 Host 设置。应用设置存在客户端，Host 设置存在所选 Host，由所有客户端共用。
- 用量窗口可以固定到状态栏；定时任务由 daemon 执行，客户端关闭后仍会运行。
