# Ait NSH 六端重构 — UI/UX 体系架构与并行施工蓝图

> **目标框架**：`longbridge/nsh` **v0.12.0+**（macOS / iOS / Windows / Linux / Android / Web 六端单仓同构）
> **核心策略**：多组件库“拿来主义”组合 + Apple 原生液态玻璃与非 Apple 扁平 1px 材质硬分流 + 标准 `shadcn/tweakcn` JSON 主题热切换总线 + 原版 Ait (`apps/mobile` + `apps/desktop`) 1:1 UX 还原（明确砍掉 Vim 模式）+ 零冲突 Zerg 并行切分。
> **真实性声明**：本文档所有 NSH 0.12 API 与四个组件库的包名、导出符号、Props 签名均已通过 `gh api` 逐行核验自上游真实源码；所有原版 Ait UX 流程均核验自本仓库 `apps/mobile/src/` 与 `apps/desktop/src/`。

---

## 1. 多组件库“拿来主义”整合矩阵（源码核验版）

### 1.1 依赖安装与引入策略

在 `nsh.json` 中通过 NSH 原生 `dependencies`（`nshm`）声明三大组件库，零 `node_modules` 负担；`ELY` 仅静态拷贝其 22 份色板 JSON 到 `src/theme/presets/ely/`，**绝不引入其旧版 0.11 Rust 组件**：

```json
{
  "nsh": ">=0.12",
  "dependencies": {
    "shadcn-nsh": { "github": "aningdev/shadcn-nsh" },
    "nsh-shadcn": { "github": "caoxing9/nsh-shadcn" },
    "tyray-nsh-ui": { "github": "TyrayLabs/tyray-nsh-ui" }
  }
}
```

> **构建与私有模块核验说明**：
> 1. **`aningdev/shadcn-nsh` (`v0.34.0`, 纯 TSX `nshm`)**：
>    - 导出子路径（核验自 `nsh.json`）：`"shadcn-nsh"`（全量组件）、`"shadcn-nsh/theme"`（主题运行时与 `defineTheme` / `selectTheme`）、`"shadcn-nsh/themes/apple"`、`"shadcn-nsh/themes/shadcn"`、`"shadcn-nsh/themes/native"` 等。
>    - **重要核验细节**：`packages/ui/lib/haptics.ts` 与 `packages/ui/lib/press-stretch.tsx` **未**在 `"shadcn-nsh"` 根入口重导出（`packages/ui/index.ts` 注释明确将其作为内部工具）。`shadcn-nsh` 自身的 `Button` / `Pressable` 会在主题 `feedback.press.stretch > 0 || follow > 0` 时自动启用 `pressStretch`。对于 Ait 自定义交互控件，我们将 `haptics.ts`（23 行，封装 `nsh/mobile` 的 `Haptics`）与 `press-stretch.tsx` 精简复刻/vendor 至 `src/ui/lib/`，供内部组件直接调用。
> 2. **`caoxing9/nsh-shadcn` (Rust `nshm`)**：
>    - 作为 Rust `nshm` 直接向 TSX 暴露零 JS 开销的原生组件（需 Rust 工具链，Ait 仓库已具备）。
>    - 注意：其文本内容通过 props 传入（`label` / `title` / `text`），而非字符串 children。
>    - *轻量化备选（仅在纯前端 Web-only 沙盒无 Rust 编译环境时启用）*：`TyrayLabs/tyray-nsh-ui` 也自带纯 TSX 版 `Questionnaire`（`items: QuestionnaireItem[]`, `onSubmit: (answers) => void`），两者可在 `src/ui/questionnaire.tsx` 封装为同一适配接口，默认主通道为 `nsh-shadcn`（支持 `shortcuts="letters"|"numbers"` 与精细复合插槽）。
> 3. **`TyrayLabs/tyray-nsh-ui` (纯 TSX `nshm`)**：
>    - 仅取用 `TerminalTabs` 与 `Mentions`（及其辅助类型 `TerminalHost`, `TerminalTab`, `TerminalTabsRef`, `TerminalConnect`, `MentionItem`）。
>    - **绝对禁止调用 `tyray-nsh-ui` 的 `applyTheme()`**，避免与 `theme-bus.ts` 争抢 NSH `setTheme()` 所有权。

### 1.2 精准能力分工与真实导出/Props 核验表

| 能力域 | 来源库 | 真实导出符号（已核验） | 关键 Props / 签名（已核验） |
|---|---|---|---|
| **窗口/宿主原语** | `nsh` / `nsh/desktop` / `nsh/mobile` | `View`, `Text`, `Scroll`, `List`, `Image`, `Canvas`, `WebView`, `Video`, `Overlay`, `Window`, `currentWindow`, `titleBar`, `Menu`, `Tray`, `GlobalShortcut`, `BackHandler`, `Haptics`, `InputAccessoryView`, `setTheme`, `setColorScheme`, `token`, `platform`, `horizontalSizeClass` | `WebView`: `src`, `html`, `baseUrl`, `allowOrigin`, `allowNavigation`, `injectedJavaScript`, `injectedJavaScriptBeforeContentLoaded`, `incognito`, `onNavigationStateChange`, `onMessage`, ref `goBack/goForward/reload/postMessage/injectJavaScript` |
| **导航与工作区框架** | `shadcn-nsh` | `AdaptiveNav`, `SplitView`, `SplitViewSidebar`, `SplitViewContent`, `SplitViewDetail`, `SplitViewHeader`, `SplitViewTrigger`, `DockArea`, `DockTab`, `DockDragPreview`, `NavStack`, `NavPage`, `TitleBar`, `CollapsingHeader`, `ProgressiveBlur` | `AdaptiveNav`: `destinations`, `value`, `onValueChange`, `compact?: "tabs"\|"drawer"`, `form?`, `stackOf?`, `sidebarHeader?`, `drawer?`; `DockArea`: `layout`, `onLayoutChange`, `compact?`, `panels`, `renderPanel`, `renderTab`, `renderToolbar`, `renderTabBarPrefix`, `onPanelDropOutside`, ref `addPanel/removePanel/closePanel/movePanel/splitAt/selectPanel/toggleDock/toggleZoom` |
| **主力基础与弹层控件** | `shadcn-nsh` | `Button`, `IconButton`, `ButtonGroup`, `Input`, `InputGroup`, `Select`, `Combobox`, `Command`, `Tree`, `Tabs`, `SegmentedControl`, `Switch`, `Checkbox`, `RadioGroup`, `Slider`, `Dialog`, `AlertDialog`, `Sheet`, `Popover`, `HoverCard`, `Menu`, `ContextMenu`, `Tooltip`, `Toast`, `Badge`, `Card`, `Item`, `Avatar`, `Kbd`, `Separator`, `Skeleton`, `Spinner`, `Progress`, `Empty`, `DataTable`, `ShortcutInput`, `ImageViewer`, `ThemeTransition`, `Roll`, `Swap`, `Icon` | 全部基于 `nsh/base` + `shadcn-nsh/theme` 运行时，自动响应 `selectTheme()` 与触控/指针密度切换 |
| **对话与 Agent Trace** | `shadcn-nsh` + `nsh/base` | `Message`, `MessageScroller`, `Bubble`, `Attachment`, `CodeBlock`, `TextView`, `Trace`, `TraceLine`, `TraceButton`, `TraceLink`, `TraceIcon`, `TraceTitle`, `TraceDescription`, `TraceCollapsible`, `TraceCollapsibleTrigger`, `TraceCollapsibleContent` | `TextView`: `markdown`, `html`, `selectable`, `options={{ streaming }}`, `streamingCaret`, `classes`, `onLinkPress`, `links="report"\|"open"`; `TraceLine`: `status?: "running"\|"pending"\|"error"`; `TraceCollapsible`: `reveal?: boolean` |
| **代码编辑与 Diff** | `shadcn-nsh` + `nsh/base` | `Editor`, `DiffView` | `Editor`: `value`, `onChange({ value, edits })`, `language`, `softWrap`, `readOnly`, `search`, `onSearchChange`, `diagnostics`, `decorations`, ref `run/replace/replaceAll`; `DiffView`: `oldValue`, `newValue`, `patch`, `layout: "split"\|"unified"`, `inline`, `ignoreWhitespace`, `renderFileHeader`, `renderHunkActions`, `onChange`, ref `nextHunk/previousHunk/revertHunk/acceptHunk/toggleFile/revealLine` |
| **用量图表** | `nsh/base/plot` / `shadcn-nsh` | `Plot`, `Line`, `Area`, `Bar`, `Rule`, `Dot`, `Grid`, `Pie`, `Arc` | 原生硬件绘制，通过 `stroke-*`/`fill-*` 与 `token("chart-1".."chart-5")` 响应主题 |
| **多步问答与审批卡** | `nsh-shadcn` | `Questionnaire`, `QuestionnaireProgress`, `QuestionnaireItem`, `QuestionnaireTitle`, `QuestionnaireDescription`, `QuestionnaireChoices`, `QuestionnaireChoice`, `QuestionnaireInput`, `QuestionnaireError`, `QuestionnaireActions`, `QuestionnairePrevious`, `QuestionnaireSkip`, `QuestionnaireNext`, `QuestionnaireSubmit` | `Questionnaire`: `item?`, `defaultItem?`, `items?`, `shortcuts?: "none"\|"letters"\|"numbers"`, `onItemChange`, `onSubmit({ answers: QuestionnaireAnswer[] })`; `QuestionnaireItem`: `name`, `multiple?`, `required?`; `QuestionnaireChoice`: `value`, `label`, `description?` |
| **多标签终端 & 提及输入** | `tyray-nsh-ui` | `TerminalTabs`, `TerminalHost`, `TerminalTab`, `TerminalTabsRef`, `Mentions`, `MentionItem`, `MentionsProps` | `TerminalTabs`: `hosts: TerminalHost[]`, `defaultOpen?`, `defaultSplit?` (1–3), `onTabsChange?`, `onStatusChange?`, `defaultScheme?`, `defaultFontSize?`, ref `{ open, current }`; `Mentions`: `items: T[] \| Record<string, T[]>`（直接支持 `{"@": files, "/": commands}`）, `onSelect`, `onSearch`, `filterable`, `loading`, `placement: "top"\|"bottom"`, `renderItem` |
| **22 套内置主题色板** | `ELY` (`themes/*.json`) | 仅静态 JSON 资产：`zinc`, `neutral`, `stone`, `slate`/`mist`, `mauve`, `olive`, `taupe`, `blue`, `indigo`, `violet`, `purple`, `fuchsia`, `pink`, `rose`, `red`, `orange`, `amber`, `yellow`, `lime`, `green`, `emerald`, `teal`, `cyan`, `sky` | 标准 `{ cssVars: { theme: { radius, font-sans, font-mono }, light: { ..., syntax }, dark: { ..., syntax } } }`，直连 `theme-bus.ts` |

---

## 2. 六端材质硬分流规范（`src/theme/surface-gate.ts`）

### 2.1 硬分流矩阵（零妥协规则）

| 目标平台 | `platform.os` | 材质等级 (`SurfaceTier`) | 悬浮 Chrome（顶栏 / 悬浮输入框 / 侧栏 / 弹层 / 抽屉） | 阅读与编码主画布（聊天正文 / `TextView` / `CodeBlock` / `Editor` / `DiffView` / `Terminal`） | 圆角曲率 (`borderCurve`) |
|---|---|---|---|---|---|
| **macOS 26+** | `"macos"` (`major >= 26`) | `"apple-liquid-glass"` | 原生 `NSGlassEffectView`（`glassEffect: "regular"` / `"clear"`，macOS 27+ 支持 `"regular interactive"`）+ `backdropFilter` 低版本兜底 + 连续曲率圆角 + 内容全高穿透滚动折射 | **100% 纯色不透明** (`bg-background` / `bg-card` + `glassEffect: "none"`) | `"continuous"` |
| **macOS 14–25** | `"macos"` (`major < 26`) | `"apple-frosted"` | 原生 `NSVisualEffectView` (`macos={{ backdrop: { material: "sidebar"\|"headerView"\|"hudWindow"\|"popover"\|"menu", blending: "withinWindow"\|"behindWindow", state: "active"\|"followsWindowActiveState" } }}`) + 连续曲率圆角 | **100% 纯色不透明** | `"continuous"` |
| **iOS 26+** | `"ios"` (`major >= 26`) | `"apple-liquid-glass"` | 原生 `UIGlassEffect`（`glassEffect: "regular"` / `"regular interactive"` / `"clear"`）+ `ios={{ backdropMaterial }}` 兜底 + 连续曲率圆角 + 内容全高穿透滚动折射 | **100% 纯色不透明** | `"continuous"` |
| **iOS 15–25** | `"ios"` (`major < 26`) | `"apple-frosted"` | 原生 UIKit 磨砂材质 (`ios={{ backdropMaterial: "regular"\|"thin"\|"ultraThin" }}` + `backdropFilter: "blur(30px)"`) + 连续曲率圆角 | **100% 纯色不透明** | `"continuous"` |
| **Windows** | `"windows"` | `"flat-crisp"` | **强制 `glass-none` (`glassEffect: "none"`)** + 无 `backdropFilter` + 无 `windows.backdrop` + 纯色 `bg-card`/`bg-popover` + `1px` `border-border` | **100% 纯色不透明** | `"circular"` (默认) |
| **Linux** | `"linux"` | `"flat-crisp"` | **强制 `glass-none`** + 无模糊 + 纯色 `bg-card`/`bg-popover` + `1px` `border-border` | **100% 纯色不透明** | `"circular"` |
| **Android** | `"android"` | `"flat-crisp"` | **强制 `glass-none`** + 无模糊 + 纯色 `bg-card`/`bg-popover` + `1px` `border-border`（**彻底杜绝 Android 13+ 触发 `Glass.java` AGSL `RuntimeShaderEffect` 与 `Backdrop` Picture 重录**） | **100% 纯色不透明** | `"circular"` |
| **Web** | `"web"` | `"flat-crisp"` | **强制 `glass-none`** + 无 `backdropFilter` + 纯色 `bg-card`/`bg-popover` + `1px` `border-border` | **100% 纯色不透明** | `"circular"` |

### 2.2 完整实现图纸：`src/theme/surface-gate.ts`

```ts
import type { BackdropMaterial, MacOsBackdrop, ViewStyle } from "nsh";
import { colorScheme, platform } from "nsh";
import type { ThemePatch } from "shadcn-nsh/theme";

export type SurfaceTier = "apple-liquid-glass" | "apple-frosted" | "flat-crisp";

export type FloatingChromeRole =
  | "header"
  | "composer"
  | "sidebar"
  | "dock-pill"
  | "popover"
  | "sheet";

export interface GatedSurfaceProps {
  readonly class: string;
  readonly style: ViewStyle;
  readonly platformProps: {
    readonly macos?: { readonly backdrop: MacOsBackdrop };
    readonly ios?: { readonly backdropMaterial: BackdropMaterial };
  };
  /** Apple 端悬浮顶栏/底栏是否启用全高内容穿透滚动折射 */
  readonly enablesScrollRefraction: boolean;
}

function parseMajorOsVersion(version: string): number {
  const match = /^(\d+)/.exec(version.trim());
  return match ? Number.parseInt(match[1], 10) : 0;
}

export const IS_APPLE_PLATFORM =
  platform.os === "macos" || platform.os === "ios";

export const OS_MAJOR_VERSION = parseMajorOsVersion(platform.version);

/** 运行期只读材质档位（六端硬分流唯一真相源） */
export const SURFACE_TIER: SurfaceTier = !IS_APPLE_PLATFORM
  ? "flat-crisp"
  : OS_MAJOR_VERSION >= 26
    ? "apple-liquid-glass"
    : "apple-frosted";

/** 是否允许交互式液态玻璃（iOS 26+ 或 macOS 27+） */
export const SUPPORTS_INTERACTIVE_GLASS =
  (platform.os === "ios" && OS_MAJOR_VERSION >= 26) ||
  (platform.os === "macos" && OS_MAJOR_VERSION >= 27);

const MACOS_MATERIAL_BY_ROLE: Record<FloatingChromeRole, MacOsBackdrop> = {
  header: { material: "headerView", blending: "withinWindow", state: "active" },
  composer: { material: "hudWindow", blending: "withinWindow", state: "active" },
  sidebar: { material: "sidebar", blending: "withinWindow", state: "followsWindowActiveState" },
  "dock-pill": { material: "hudWindow", blending: "withinWindow", state: "active" },
  popover: { material: "popover", blending: "behindWindow", state: "active" },
  sheet: { material: "sheet", blending: "withinWindow", state: "active" },
};

const IOS_MATERIAL_BY_ROLE: Record<FloatingChromeRole, BackdropMaterial> = {
  header: "regular",
  composer: "regular",
  sidebar: "regular",
  "dock-pill": "thin",
  popover: "regular",
  sheet: "thick",
};

/**
 * 悬浮导航/输入/侧栏/浮层表面门禁。
 * 严禁业务组件绕过本函数手写 glass / backdropFilter / backdrop-blur-*。
 */
export function floatingChromeSurface(
  role: FloatingChromeRole,
  options?: { readonly interactive?: boolean; readonly clear?: boolean },
): GatedSurfaceProps {
  // 1. Non-Apple 平台（windows / linux / android / web）：硬锁定扁平 1px 细边框，零玻璃零模糊
  if (SURFACE_TIER === "flat-crisp") {
    const bgClass =
      role === "popover"
        ? "bg-popover"
        : role === "sidebar"
          ? "bg-background"
          : "bg-card";
    const borderClass =
      role === "header"
        ? "border-b border-border"
        : role === "sidebar"
          ? "border-r border-border"
          : "border border-border";
    return {
      class: `glass-none ${bgClass} ${borderClass}`,
      style: { glassEffect: "none" },
      platformProps: {},
      enablesScrollRefraction: false,
    };
  }

  const dark = colorScheme() === "dark";

  // 2. Apple 高版本（macOS 26+ / iOS 26+）：原生 Liquid Glass + 连续曲率圆角
  if (SURFACE_TIER === "apple-liquid-glass") {
    const baseGlass = options?.clear ? "clear" : "regular";
    const glassEffect =
      options?.interactive && SUPPORTS_INTERACTIVE_GLASS
        ? (`${baseGlass} interactive` as const)
        : baseGlass;

    return {
      class: options?.clear ? "glass-clear" : "glass",
      style: {
        glassEffect,
        // 供老系统或无合成层回退的温和模糊
        backdropFilter: "blur(20px)",
        borderCurve: "continuous",
        // 极轻半透明底，避免不透明背景盖住原生玻璃光学折射
        backgroundColor: dark ? "rgba(24, 24, 27, 0.08)" : "rgba(255, 255, 255, 0.08)",
        borderWidth: 0.5,
        borderColor: dark ? "rgba(255, 255, 255, 0.14)" : "rgba(0, 0, 0, 0.08)",
      },
      platformProps:
        platform.os === "ios"
          ? { ios: { backdropMaterial: IOS_MATERIAL_BY_ROLE[role] } }
          : {},
      enablesScrollRefraction: role === "header" || role === "composer" || role === "dock-pill",
    };
  }

  // 3. Apple 低版本（macOS 14-25 / iOS 15-25）：自动回退原生磨砂玻璃
  return {
    class: "glass-none",
    style: {
      glassEffect: "none",
      borderCurve: "continuous",
      ...(platform.os === "ios"
        ? {
            backdropFilter: "blur(30px)",
            // iOS 需要微弱底色以向系统指示浅/深色 material 变体
            backgroundColor: dark ? "rgba(18, 18, 22, 0.02)" : "rgba(255, 255, 255, 0.02)",
          }
        : {}),
      borderWidth: 0.5,
      borderColor: dark ? "rgba(255, 255, 255, 0.12)" : "rgba(0, 0, 0, 0.08)",
    },
    platformProps:
      platform.os === "macos"
        ? { macos: { backdrop: MACOS_MATERIAL_BY_ROLE[role] } }
        : { ios: { backdropMaterial: IOS_MATERIAL_BY_ROLE[role] } },
    enablesScrollRefraction: role === "header" || role === "composer" || role === "dock-pill",
  };
}

/**
 * 正文阅读画布、代码块、DiffView、Editor、Terminal 专用纯色不透明门禁。
 * 六端一律 100% 不透明、零玻璃，防眼疲劳与滚动掉帧。
 */
export function solidReadingSurface(variant: "canvas" | "elevated" = "canvas"): {
  readonly class: string;
  readonly style: ViewStyle;
} {
  return {
    class: variant === "elevated" ? "glass-none bg-card border border-border" : "glass-none bg-background",
    style: {
      glassEffect: "none",
      ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
    },
  };
}

/**
 * 注入到 shadcn-nsh `defineTheme()` 的 surfaces 覆写补丁：
 * - 非 Apple 平台彻底关闭 shadcn-nsh 内置组件（Sheet / Popover / Dialog / Tooltip / Dock）的任何 material（material: null），
 *   从根源杜绝 Android AGSL 与 Windows/Web 模糊。
 * - Apple 平台保持 apple 主题原生材质映射。
 */
export function surfaceGateThemeSurfaces(): ThemePatch["surfaces"] {
  if (IS_APPLE_PLATFORM) {
    return {
      chrome: { material: SURFACE_TIER === "apple-liquid-glass" ? "glass-regular" : "acrylic" },
      dock: { material: SURFACE_TIER === "apple-liquid-glass" ? "glass-regular" : "acrylic" },
      overlay: { material: "acrylic" },
      modal: { material: "acrylic", intensity: 1 },
      hint: { material: "acrylic" },
    };
  }
  return {
    chrome: { material: null, border: "border" },
    dock: { material: null, border: "border" },
    overlay: { material: null, border: "border" },
    modal: { material: null, border: "border" },
    hint: { material: null, border: "border" },
  };
}
```

### 2.3 全高滚动折射布局规约（Apple 专属）
在聊天主视图 (`src/stream/AgentStreamView.tsx`) 中：
- 当 `floatingChromeSurface("header").enablesScrollRefraction === true`（仅 macOS/iOS）：
  - 消息 `<MessageScroller>` 占满容器 `flex-1`（`top: 0, bottom: 0`），通过 `contentStyle={{ paddingTop: headerHeight + 12, paddingBottom: composerHeight + 16 }}` 留出安全滚动净空。
  - 顶栏（Agent 标题/状态/工具栏）与底部 Composer 采用 `position: "absolute"` 悬浮于滚动内容之上，配 `floatingChromeSurface("header")` / `floatingChromeSurface("composer")`，并在顶/底边可选叠加极薄 `ProgressiveBlur`（仅 Apple）。消息滚过顶栏与输入框下方时产生真实液态玻璃折射。
- 当 `enablesScrollRefraction === false`（Windows / Linux / Android / Web）：
  - 顶栏、`<MessageScroller class="flex-1">`、底部 Composer 采用普通 `flex-col` 三段式流式布局，之间用 `1px` `border-border` 清晰分隔，零遮挡、零额外合成层开销。

---

## 3. 自定义 JSON 主题热切换总线（`src/theme/theme-bus.ts`）

### 3.1 设计原理：单一真相源原子联动

根据对 NSH 0.12 `setTheme()` 与 `shadcn-nsh/theme` `runtime/state.ts` 的源码核验：
- `shadcn-nsh/theme` 的 `selectTheme(appTheme)` 在内部会自动调用 NSH 核心的 `setTheme(appTheme.theme)`！
- NSH 的 `setTheme()` 会实时刷新：
  1. 所有 Tailwind Token 类（`bg-background`, `text-foreground`, `bg-primary`, `rounded-(--radius)`, `text-sm` 等）——直接同步驱动 **`tyray-nsh-ui`** 与 **`nsh-shadcn`** 组件！
  2. TSX 的响应式 `token("...")` 与 Rust `nsh_base::theme()`——同步驱动 `TextView`、`Editor`、`DiffView`、`Plot` 及 `syntax` 语法高亮配色！
- `selectTheme()` 同时递增 `shadcn-nsh/theme` 的 `epoch` 信号——直接同步刷新所有 **`shadcn-nsh`** 运行时组件（`Button`, `AdaptiveNav`, `DockArea`, `SplitView`, `Trace`, `Dialog`, `Sheet` 等）！

> **关键细节（经源码核验）**：`shadcn-nsh` 的 `compileNshTheme()` 默认输出的 `appTheme.theme.cssVars.{light,dark}` 不包含 NSH 0.12 的 `syntax` 代码高亮对象。因此 `theme-bus.ts` 在调用 `defineTheme()` 后，必须将输入 JSON 中的 `cssVars.light.syntax` / `cssVars.dark.syntax`（或默认语法高亮色板）合并进编译产物的 `theme.cssVars.{light,dark}.syntax`，再交由 `selectTheme()` 一次原子下发！

### 3.2 兼容格式（`StandardThemeJson`）

同时支持以下三种 JSON 格式热导入与切换：
1. **标准 NSH / ELY JSON**（`ELY-NSH-Shadcn-Components/crates/ely-shadcn/themes/*.json`）：`{ cssVars: { theme?, light: { ..., syntax? }, dark: { ..., syntax? } } }`
2. **标准 shadcn/ui Registry & tweakcn 导出 JSON**：`{ name?, label?, cssVars: { theme?, light: { background, foreground, primary, ... }, dark: { ... } } }`（支持 hex / `rgb()` / `hsl()` / `oklch()`，由 NSH 0.12 原生 CSS Color 4 解析器直接解析！）
3. **带自定义元数据的高级主题包**：允许可选附带 `id`, `label`, `radius`, `fontSans`, `fontMono`, `syntax`。

### 3.3 完整实现图纸：`src/theme/theme-bus.ts`

```ts
import type { SyntaxStyle, Theme } from "nsh";
import { colorScheme, setColorScheme, signal, Storage } from "nsh";
import {
  type AppTheme,
  type CorePalette,
  defineTheme,
  selectTheme,
  setMaterialIntensity,
} from "shadcn-nsh/theme";
import appleBase from "shadcn-nsh/themes/apple";
import shadcnBase from "shadcn-nsh/themes/shadcn";

import { IS_APPLE_PLATFORM, surfaceGateThemeSurfaces } from "./surface-gate";

export type AppearanceMode = "system" | "light" | "dark";

export interface SyntaxThemeMap {
  comment?: SyntaxStyle;
  keyword?: SyntaxStyle;
  string?: SyntaxStyle;
  number?: SyntaxStyle;
  title?: SyntaxStyle;
  attribute?: SyntaxStyle;
  type?: SyntaxStyle;
  operator?: SyntaxStyle;
}

export interface StandardShadcnThemeJson {
  id?: string;
  name?: string;
  label?: string;
  cssVars: {
    theme?: Record<string, string | number>;
    light: Record<string, string | number | SyntaxThemeMap>;
    dark: Record<string, string | number | SyntaxThemeMap>;
  };
}

export interface RegisteredThemePreset {
  readonly id: string;
  readonly label: string;
  readonly source: "builtin" | "ely" | "custom";
  readonly json: StandardShadcnThemeJson;
}

const STORAGE_KEY_THEME_ID = "ait.theme.activeId.v1";
const STORAGE_KEY_APPEARANCE = "ait.theme.appearance.v1";
const STORAGE_KEY_CUSTOM_THEMES = "ait.theme.customList.v1";

const activeThemeIdSig = signal<string>("ely-zinc");
const appearanceModeSig = signal<AppearanceMode>("system");
const customPresetsSig = signal<RegisteredThemePreset[]>([]);
const lastThemeErrorSig = signal<string | null>(null);

export const activeThemeId = () => activeThemeIdSig();
export const appearanceMode = () => appearanceModeSig();
export const resolvedColorScheme = () => colorScheme();
export const customThemePresets = () => customPresetsSig();
export const lastThemeError = () => lastThemeErrorSig();

/** 提取合法核心色板字段，并为缺失的 shadcn-nsh 必需语义键提供安全兜底 */
function normalizePalette(
  raw: Record<string, string | number | SyntaxThemeMap>,
  mode: "light" | "dark",
): Partial<CorePalette> {
  const str = (key: string): string | undefined => {
    const v = raw[key];
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
  };

  const border = str("border") ?? (mode === "dark" ? "#ffffff1a" : "#e4e4e7");
  return {
    ...(str("background") ? { background: str("background")! } : {}),
    ...(str("card") ? { card: str("card")! } : {}),
    ...(str("popover") ? { popover: str("popover")! } : {}),
    ...(str("muted") ? { muted: str("muted")! } : {}),
    ...(str("foreground") ? { foreground: str("foreground")! } : {}),
    ...(str("muted-foreground") ? { "muted-foreground": str("muted-foreground")! } : {}),
    ...(str("primary") ? { primary: str("primary")! } : {}),
    ...(str("primary-foreground") ? { "primary-foreground": str("primary-foreground")! } : {}),
    ...(str("primary-ink") ? { "primary-ink": str("primary-ink")! } : {}),
    ...(str("secondary") ? { secondary: str("secondary")! } : {}),
    ...(str("accent") ? { accent: str("accent")! } : {}),
    border,
    line: str("line") ?? border,
    ...(str("input") ? { input: str("input")! } : {}),
    ...(str("ring") ? { ring: str("ring")! } : {}),
    info: str("info") ?? (mode === "dark" ? "#60a5fa" : "#1d4ed8"),
    success: str("success") ?? (mode === "dark" ? "#4ade80" : "#15803d"),
    warning: str("warning") ?? (mode === "dark" ? "#fbbf24" : "#b45309"),
    ...(str("destructive") ? { destructive: str("destructive")! } : {}),
    ...(str("card-foreground") ? { "card-foreground": str("card-foreground")! } : {}),
    ...(str("popover-foreground") ? { "popover-foreground": str("popover-foreground")! } : {}),
    ...(str("secondary-foreground") ? { "secondary-foreground": str("secondary-foreground")! } : {}),
    ...(str("accent-foreground") ? { "accent-foreground": str("accent-foreground")! } : {}),
    ...(str("chart-1") ? { "chart-1": str("chart-1")! } : {}),
    ...(str("chart-2") ? { "chart-2": str("chart-2")! } : {}),
    ...(str("chart-3") ? { "chart-3": str("chart-3")! } : {}),
    ...(str("chart-4") ? { "chart-4": str("chart-4")! } : {}),
    ...(str("chart-5") ? { "chart-5": str("chart-5")! } : {}),
  };
}

function parseRadiusPoints(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.endsWith("rem")) {
    const n = Number.parseFloat(trimmed);
    return Number.isFinite(n) ? Math.round(n * 16) : undefined;
  }
  if (trimmed.endsWith("px")) {
    const n = Number.parseFloat(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/**
 * 将标准 shadcn / tweakcn / ELY JSON 编译为受平台材质门禁保护的 shadcn-nsh AppTheme，
 * 并保留 NSH 0.12 `syntax` 代码高亮色板。
 */
export function compileThemeJson(
  id: string,
  label: string,
  json: StandardShadcnThemeJson,
): AppTheme {
  // Apple 平台继承 appleBase（连续曲率圆角、Apple 动效与触感弹簧）；
  // 非 Apple 平台继承 shadcnBase（flat 平面、press.scale: 1、1px 细边框）
  const base = IS_APPLE_PLATFORM ? appleBase : shadcnBase;
  const radius = parseRadiusPoints(json.cssVars.theme?.radius);

  const compiled = defineTheme({
    id,
    label,
    extends: base,
    tokens: {
      light: normalizePalette(json.cssVars.light, "light"),
      dark: normalizePalette(json.cssVars.dark, "dark"),
      ...(json.cssVars.theme?.["font-sans"]
        ? { fontSans: String(json.cssVars.theme["font-sans"]) }
        : {}),
      ...(json.cssVars.theme?.["font-mono"]
        ? { fontMono: String(json.cssVars.theme["font-mono"]) }
        : {}),
    },
    ...(radius !== undefined
      ? {
          metrics: {
            radius: {
              control: radius,
              card: Math.max(radius + 2, 8),
              overlay: Math.max(radius + 4, 10),
            },
          },
        }
      : {}),
    // 平台材质硬分流覆写：保证所有 shadcn-nsh 组件在非 Apple 平台 0 玻璃 0 模糊
    surfaces: surfaceGateThemeSurfaces(),
  });

  // 透传 ELY / 自定义 JSON 中的 NSH 0.12 `syntax` 代码高亮配置给 Editor / DiffView / TextView
  const lightSyntax = json.cssVars.light.syntax;
  const darkSyntax = json.cssVars.dark.syntax;
  const nshTheme = compiled.theme as unknown as Theme & {
    cssVars: { light: Record<string, unknown>; dark: Record<string, unknown> };
  };
  if (lightSyntax && typeof lightSyntax === "object") {
    nshTheme.cssVars.light = { ...nshTheme.cssVars.light, syntax: lightSyntax };
  }
  if (darkSyntax && typeof darkSyntax === "object") {
    nshTheme.cssVars.dark = { ...nshTheme.cssVars.dark, syntax: darkSyntax };
  }

  return compiled;
}

/** 原子热切换主题（同时刷新 NSH 核心、shadcn-nsh、nsh-shadcn、tyray-nsh-ui） */
export function applyThemePreset(preset: RegisteredThemePreset): boolean {
  try {
    const appTheme = compileThemeJson(preset.id, preset.label, preset.json);
    // selectTheme 内部同步调用 NSH setTheme(appTheme.theme) 并更新 shadcn-nsh 运行时信号
    selectTheme(appTheme);
    setMaterialIntensity(IS_APPLE_PLATFORM ? 0.5 : 0);
    activeThemeIdSig.set(preset.id);
    lastThemeErrorSig.set(null);
    void Storage.set(STORAGE_KEY_THEME_ID, preset.id);
    return true;
  } catch (err) {
    lastThemeErrorSig.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

/** 校验并导入用户粘贴/上传的 shadcn / tweakcn JSON 主题 */
export function importCustomThemeJson(rawText: string, customLabel?: string): RegisteredThemePreset {
  const parsed = JSON.parse(rawText) as StandardShadcnThemeJson;
  if (!parsed?.cssVars?.light || !parsed?.cssVars?.dark) {
    throw new Error("Invalid theme JSON: missing cssVars.light or cssVars.dark");
  }
  const id = parsed.id ?? `custom-${Date.now()}`;
  const label = customLabel?.trim() || parsed.label || parsed.name || "Custom Theme";
  const preset: RegisteredThemePreset = { id, label, source: "custom", json: parsed };

  // 先预编译并校验，失败时不污染已保存列表与当前画面
  const ok = applyThemePreset(preset);
  if (!ok) throw new Error(lastThemeErrorSig() ?? "Theme failed validation");

  customPresetsSig.update((list) => [...list.filter((p) => p.id !== id), preset]);
  void Storage.set(STORAGE_KEY_CUSTOM_THEMES, JSON.stringify(customPresetsSig()));
  return preset;
}

export function setAppearance(mode: AppearanceMode): void {
  appearanceModeSig.set(mode);
  setColorScheme(mode);
  void Storage.set(STORAGE_KEY_APPEARANCE, mode);
}

/** 应用启动时调用：加载内置 ELY 22 色板 + 用户自定义主题 + 恢复上次选择 */
export function initThemeBus(builtinPresets: readonly RegisteredThemePreset[] = []): void {
  // 先同步加载默认主题，确保首帧零闪烁
  const fallback = builtinPresets[0];
  if (fallback) applyThemePreset(fallback);

  // 异步恢复持久化偏好
  void (async () => {
    const [savedMode, savedCustom, savedId] = await Promise.all([
      Storage.get(STORAGE_KEY_APPEARANCE),
      Storage.get(STORAGE_KEY_CUSTOM_THEMES),
      Storage.get(STORAGE_KEY_THEME_ID),
    ]);
    if (savedMode === "light" || savedMode === "dark" || savedMode === "system") {
      setAppearance(savedMode);
    }
    let customs: RegisteredThemePreset[] = [];
    if (savedCustom) {
      try {
        customs = JSON.parse(savedCustom) as RegisteredThemePreset[];
        customPresetsSig.set(customs);
      } catch {
        // ignore corrupted custom storage
      }
    }
    const all = [...builtinPresets, ...customs];
    const target = all.find((p) => p.id === savedId);
    if (target) applyThemePreset(target);
  })();
}
```

---

## 4. 原版 Ait 1:1 UX 视图与六端自适应蓝图

> **视觉北极星：比原版 Ait 更干净 — 彻底终结非正文 UI「全是字」文字墙**
> 能力 1:1 保留，但把文字密度只留给真正的对话正文与代码区；**所有非长文本对话的 UI 组件**严格控字数、拉留白、做减法：
> - **非正文 UI 严格文案预算**：按钮/Tab/菜单项 1–2 个短词；侧栏单行标题截断 + 最多 1–2 项极短副信息；设置页/空状态/审批卡去掉“说明书式”多余副标题与提示横幅；折叠态 Tool Trace 仅单行 `图标 + 动词 + 短目标`。
> - **非正文 UI 呼吸感间距与字距层次**：禁止同权重文字紧贴堆叠；保证图标与文字 `gap-2`、列表行 `py-2+`、区块 `gap-4`–`gap-6`，用字号/灰阶/留白拉开主次。
> - **去框化**：用留白与极轻微底色差替代层层边框，严禁卡片套卡片与双线重叠，避免高饱和彩底 Badge 轰炸。
> - **安静阅读流与收敛 Chrome**：对话流居中舒适列宽（`760–820pt`）；顶栏与 Composer 只留高频主控件，低频开关收纳至图标 Popover / Sheet。

以下完整映射本仓库 `apps/mobile/src/` 与 `apps/desktop/src/` 审计出的全部核心用户流程，保证功能零遗漏，同时用 NSH 0.12 原生能力替代 Electron/Web/RN 桥接痛点。

### 4.1 六端响应式外壳（App Shell & Layout Modes）

依据 NSH 0.12 原生 `horizontalSizeClass()`（`< 600pt` 为 `"compact"`，`>= 600pt` 为 `"regular"`）与 `platform.desktop` 划分为三种呈现形态，与原版 Ait 三模式完全对齐：

1. **Desktop Wide (`platform.desktop && horizontalSizeClass() === "regular"`)**：
   - **Window Chrome**：`nsh.json` 配置 `window.titleBar.style = "hidden"`，顶部通过 `shadcn-nsh` `<TitleBar>` / `<SplitViewHeader>` 自动避让 macOS 红绿灯与 Windows 窗口控制按钮，支持 `desktop={{ windowDrag: true }}` 拖拽与多窗口（`Window.open` 支持将 `DockArea` 标签直接拖出窗口独立成新窗，`onPanelDropOutside`！）。
   - **主结构**：外层 `<SplitView>` 左侧为可缩放 `LeftSidebar`（200–600pt，默认 300pt；Focus Mode 可一键隐藏）+ 右侧中心工作区为 `<DockArea>`（原生支持无限层级水平/垂直分屏、拖拽合并/分屏、右键标签菜单、Zoom 最大化单 Pane，以及右侧 `right` Dock 承载 Explorer 面板：`changes_tree` / `files` / `pull_request` 和底部 `bottom` Dock 承载 `terminal`）。
   - **底部状态栏（`StatusBar`）**：位于主工作区底部（Explorer Dock 左侧），左侧展示 `HostGroup`（Host 名称、CPU/内存/磁盘/网络）+ `WorkspaceGroup`（分支、同步、Diff 统计 `+N -M`、PR 状态）；右侧展示 `SessionItems`（上下文窗口 %）、`TasksItems`、`UsageItems`（置顶限额进度条）、`AppVersionItem`，右键 `<ContextMenu>` 可开关任意状态栏项。
2. **Tablet / Regular Native (`!platform.desktop && horizontalSizeClass() === "regular"`)**：
   - 使用 `<SplitView>`（iPadOS 原生映射为 `UISplitViewController`）实现左 Workspace 列表 + 中单工作区标签栏 + 右可折叠 Explorer Dock；无嵌套复杂多 Pane 分屏，保持触控操作舒适度。
3. **Mobile / Compact (`horizontalSizeClass() === "compact"`)**：
   - 外层使用 `shadcn-nsh` `<AdaptiveNav compact="drawer">` + 右侧 `<Sheet>`（Explorer 抽屉：Changes / Files / PR 分段切换），配合 `BackHandler`（Android 返回键优先关弹窗 → 关 Sheet/Drawer → 退路由）。
   - 顶部为 `CompactWorkspaceHeader`（Apple 端走 `floatingChromeSurface("header")` 悬浮液态玻璃；Android/Web 走 1px 平面顶栏）：项目副标题 + 当前标签切换器（点击弹出 `<Sheet>` 列出已开标签 + 新建 Agent / 新建终端 / 终端配置）+ 溢出菜单（Scripts / Browser / Schedule / Import / Copy Path & Branch / Setup）+ 右侧 Explorer 切换按钮。
   - **Sheet Stack（1:1 复刻原版 `SheetTabs`）**：子 Agent（非根 Agent、支持一键“在标签页展开”）、Provider 子 Agent、单文件预览以 92% 高度 `<Sheet>` 堆叠在当前会话上方，关闭即返回对话不打断上下文。

### 4.2 核心功能域 1:1 UX 视图映射表

#### A. Host 与连接管理（`src/hosts/`）
- **状态模型**：5 种传输连接（`directTcp`, `directSocket`, `directPipe`, `remoteSsh`, `accountRelay` + 共享访客 `shared:${shareId}`），`orderHostsLocalFirst()` 本地优先排序，多共享授权按 `(center, hostId)` 合并展示（`node > project > workspace/agent`），后台自适应延迟探测状态机（`idle | connecting | online | offline | error`，延迟优于 40ms 连续 3 次自动切换最优通道）。
- **核心 UI 组件**：
  - `HostStatusDot`（8pt 状态点：绿 `online` / 黄 `connecting` / 红 `offline|error`）。
  - `HostPicker` & `HostFilter`（基于 `shadcn-nsh` `<Combobox>`，超 10 台自动开启搜索；显示连接类型副标题 `Local` / `Relay` / `host:port`；支持 `"All hosts"`、`"+ Add host"`、齿轮直达 Host Settings）。
  - `HostChooserModal`（`<Command>` 弹窗，仅 1 台时自动选中，0 台时跳转添加页）。
  - `AddHostMethodModal`（`<Dialog>` 桌面 / `<Sheet>` 移动）：
    1. **Direct TCP**：Host (`127.0.0.1`)、Port (`7316`)、`Use SSL` Checkbox、密码框、可折叠高级 `tcp://` URI 与表单双向同步 + 连通性探测错误诊断。
    2. **Online Service / Account Relay**：服务节点选择（`auto | cn | global | custom`）、托管 OAuth 登录/取消、账号刷新/退出/注销（带二次确认）。
    3. **Remote SSH**（仅 `platform.desktop`）：`ssh://user@host` + Daemon 密码 Token（32–256 字符）。

#### B. Workspace & Worktree 树（`src/sidebar/`）
- **树结构与分组**：支持按 **Project** 分组（置顶项目与 Super Workspace 置顶，其余按最近活跃排序）与按 **Status** 分组（严格顺序：`needs_input` "Needs input" > `failed` "Failed" > `attention` "Ready to review" > `running` "Working" > `done` "Done"；折叠项目角标优先级：`needs_input > failed > running > attention > done`），顶部独立 **Pinned** 分区。
- **单行视觉（`SidebarWorkspaceRow`）**：
  - 前置图标：`Spinner`（running）、琥珀实心告警（`needs_input`）、主题强调点（`attention`/未读）、灰点（`done`）或类型图标（`Monitor` local checkout / `FolderGit2` worktree / `Folder` directory）叠加状态角标。
  - 标题行：支持配置显示 `title` 或 `branch` + 置顶图钉 + 只读共享 `"Viewer"` Badge + 尾部 Diff 统计 `+N -M` 或时间戳 + 悬停/触控省略号菜单。
  - 元数据副行（`WorkspaceMetaRow`）：点分隔可配置项（分支名、项目名、Host 标签、可点击 PR/MR 徽章、CI Checks 图标/文字、运行中服务健康摘要、彩色标签 Chips）。
- **交互**：
  - **显示偏好菜单**（`<Popover>`/`<Sheet>` 多页）：分组模式、标题来源、元数据开关、Host 过滤、Project 过滤、Label 过滤（含 Unlabelled）+ `"Manage labels"` 弹窗。
  - **右键 / 更多菜单**（`<ContextMenu>` / `<Menu>`）：Copy path、Copy branch name、Rename、Mark as read / Mark as unread、Pin / Unpin、Workspace settings、Share、Labels 子菜单、Open in new window、Open in file manager、Archive（若 `isDirty` 或 `aheadOfOrigin > 0` 展示未提交/未推送警告；乐观更新并在失败时回滚）。
  - **新建 Workspace 页**：Host 选择 → Project 选择（可新建）→ Base Branch / PR / Issue 搜索 → 隔离模式（`local` / `worktree` / `sandboxed-worktree` / `super-workspace` / `readonly`）→ 启动方式（Prompt / 空工作区 / 终端 / 语音）。
  - **归档恢复**：检测 `inspectWorkspaceRecovery` 状态（`unarchive` / `restore` / `needsHostUpgrade` / `unavailable`），一键恢复归档工作区。

#### C. 多 Agent 会话与子 Agent 层级（`src/subagents/` & `src/shell/`）
- **标签类型**：`new_tab`, `draft`, `agent`, `provider_subagent`, `terminal`, `browser`, `changes_tree`, `files`, `pull_request`, `schedule`, `bot`, `settings`, `notebook`, `file`, `working_diff`, `turn_file_diff`, `commit_diff`。
- **Agent 生命周期交互**：
  - 新建 Draft 标签 → 首条消息提交时物化为真实 Agent；支持从任意历史 Turn **Fork 到新标签 / 新工作区**；支持导入外部 Provider 会话。
  - 标签右键菜单：Copy resume command、Copy agent ID、Rename（maxLength 200）、Close left/right/others、Reload agent、Close。
  - 关闭策略（1:1 复刻）：关闭根 Agent 标签 → 归档 Agent；关闭子 Agent 标签 → 仅移出布局，保留在父 Agent 的子 Agent 轨中。
  - 取消运行中 Turn：`cancelAgent(agentId, { keepQueue? })`。
- **子 Agent 轨（`SubagentsTrack`）**：
  - 悬浮于 Composer 上方的状态胶囊（例如 `"1 needs input · 2 working"`），点击展开 Popover/Sheet 列出 Ait 托管子 Agent（含跨 Host `remoteParent`）与 Provider 原生子 Agent（支持嵌套）。
  - 支持单行操作：打开子 Agent（标签或移动 Sheet）、**Guide**（发送多行指引至运行中原生子 Agent）、**Stop**（二次确认停止）、**Detach**（提升为独立根 Agent）、**Archive**（运行中先警告）以及底部一键 **Archive finished**（带 `completed/total` 进度与失败重试）。

#### D. 流式消息时间线 + 工具 Trace + 思考块（`src/stream/`）
- **9 种 `StreamItem` 全覆盖**：`user_message`（含乐观 `clientMessageId` 对账、附件/图片/语音转录/来源标签）、`assistant_message`、`thought`、`tool_call`（`agent` 与 `orchestrator` 双源）、`todo_list`、`notification`（含编排交接组）、`compaction`（上下文压缩分割线）、`voice`、`plugin`。
- **虚拟化与双车道模型**：`tail`（已定稿历史，支持向上分页加载）+ `head`（当前流式 Turn）由 `shadcn-nsh` `<MessageScroller>` 虚拟化承载，带底部吸附控制、会话内查找（`Mod+F`）与右侧大纲导轨（Desktop 可开关）。
- **Markdown 正文**：采用 NSH 原生 `<TextView markdown={...} selectable options={{ streaming }} />`（自带 GFM 表格/任务列表/LaTeX 数学公式/GitHub Alerts/CJK 友好加粗/流式未闭合语法自动补全），代码块走 `CodeBlock`（带一键复制与 1.5s 对勾反馈），文件路径链接点击直接在工作区标签打开，Forge PR/Issue 链接带 `<HoverCard>` 预览，Mermaid 图表与可视化块支持全屏查看。
- **思考块（Thinking）**：按 `turnId` 合并同一轮多条 `thought` 为单个 `<TraceCollapsible>`，`status="running"` 时播放加载动画与脉冲标题；受 `settings.autoExpandReasoning` 控制默认展开状态。
- **工具调用 Trace（`shadcn-nsh` `<Trace>`）**：
  - 支持 `overview`（相邻工具折叠为摘要组：`Edited N files · Ran M commands · Read K files`）与 `detailed`（逐条展开）两种密度模式，过滤已由审批卡承接的 pending plan 调用。
  - 桌面端原地 `<TraceCollapsible>` 展开（限高 400pt 内滚）；移动端点击弹出 `<Sheet>` 详情。
  - 10 类工具详情专用视图：`shell`（`$ cmd` + 等宽输出）、`edit`（内嵌 `<DiffView layout="unified" />`）、`write`/`read`（带行号 `<Editor readOnly />`）、`search`（匹配行/文件列表/Web 结果）、`fetch`、`sub_agent`（`[tool] summary` 活动行）、`worktree_setup`、`plain_text`、`unknown` 结构化字段 + 图片。
- **Turn 页脚与操作**：
  - `TurnChangesCard`：折叠卡片汇总本轮修改文件数与 `+add -del`，点击文件直达 `turn_file_diff`，支持 Checkpoint 回退操作。
  - 运行中页脚：加载动画 + 实时计时 `LiveElapsed` + 等待状态 + 运行中 Fork。
  - 已完成页脚：富文本复制、Fork（新标签 / 新工作区）、耗时（悬停/点击切换为完成时间戳）。
  - 用户消息尾部：时间戳 + **Rewind** 菜单（按能力提供 `conversation` / `files` / `both` 回溯，并把原 Prompt 填回输入框）+ 复制。

#### E. Questionnaire 问答与权限审批卡（`src/approvals/`）
- **保留队列（`useRetainedPermissions`）**：合并 `agent.pendingPermissions` 与本地未确认响应，防止快照抖动导致审批卡闪烁消失；5 秒无响应显示 `"Waiting for host..."`；超时进入 `uncertain` 态锁定防重复提交，暴露 **Check status** 与 **View session**。
- **三态分发（`PermissionRequestCard`）**：
  1. `kind === "question"` → 渲染 `nsh-shadcn` `<Questionnaire shortcuts="letters">` 复合组件：顶部 `<QuestionnaireProgress>` + 多步 `<QuestionnaireItem>`（单选 `<Radio>` 点击后自动跳下一步、多选 `<Checkbox>`、可选自由输入 `<QuestionnaireInput>`、必填校验 `<QuestionnaireError>`）+ `<QuestionnaireActions>`（Previous / Skip / Next / Submit）。保留原版 Dismiss 语义（全空可选时提交空 allow，否则发送 deny）。
  2. `kind === "plan"` → 渲染可折叠 `PlanCard`（内嵌 `<TextView>` 展示计划 Markdown + `pending | approved | rejected | canceled` 状态徽章 + 底部 Implement / Deny 动作按钮）。
  3. `kind === "tool" | "commandExecution"` → 标题、原因、`bypassSafetyCheck` 风险警告、`cwd`、限高 200pt 工具详情预览，以及按重要度分级的动作按钮（Allow once 实心主色 / Allow always 描边 / Deny 幽灵按钮）。
- **旁路提问 `/btw`**：独立悬浮面板/窗口（`BtwPanel`），不阻塞主会话进行快捷问答，支持取消与一键转为独立标签。

#### F. Composer 全功能输入槽（`src/composer/`）
- **材质封装**：Apple 端包裹 `floatingChromeSurface("composer")`，非 Apple 端包裹 1px 平面卡片；输入区使用 `tyray-nsh-ui` `<Mentions>`。
- **`@files` 与 `/commands` 双前缀补全**：
  - `<Mentions items={{ "@": fileSuggestions(), "/": mergedCommands() }} placement="top" filterable={false} onSearch={...} />`。
  - `@` 触发 180ms 防抖调用 `getDirectorySuggestions`；`/` 合并客户端内置即时命令（`/exit`, `/clear`）、`/btw` 及 Host/Provider 技能命令，选中带参数提示的命令时在输入框上方展示 `CommandArgumentHint`。
  - 上下方向键在空/单行边界回溯历史 Prompt（最多 50 条）；支持灰色内联 Prompt Suggestion 与 `ContextWindowMeter` 上下文用量条；支持全屏展开编辑。
- **模型 / 模式 / 思考档位切换器**：
  - Desktop：组合选择器弹出 `ModelBrowser`（搜索、切换 Provider、Agent Profiles、Model Presets），底部内嵌 `ThinkingFooter`（`<SegmentedControl>` 选择思考档位，选模型后若需选思考档位则保持弹窗开启）；独立 Mode `<Combobox>`（`review`, `read-only`, `plan`, `acceptEdits`, `yolo`，支持快捷键轮换）+ Speed 开关 + Features 菜单。
  - Mobile：收敛为单个 `CompactModelSheet` 按钮，弹出 80%–90% 高度 `<Sheet>` 容纳上述全部控件。
- **双模式排队消息坞（Queue Dock）**：
  - 优先对接 Host 持久化队列（`HostQueueDock`）：多条折叠为 `"N queued"`，每条支持**原地编辑保存/取消**、**立即插队发送（Steer，运行中可用）**、**撤回删除**及附件计数徽章 + 重试告警横幅。
  - 无 Host 队列能力时自动降级客户端队列：编辑/撤回还原正文与附件到草稿框，立即发送失败自动回插队首。
  - 发送模式遵循 `queue | steer | interrupt`（有待审批权限时强制 `interrupt`；`Mod+Enter` 触发备选发送行为）。
- **附件托盘与输入**：回形针菜单支持选图片、原生拍照、粘贴剪贴板图片、搜索附加 Forge Issue/PR、选文件（单文件上限 256MiB）；支持文件/工作区文件拖拽与对话引用（Quote）、Diff 审查评论（Review）、浏览器元素标注（Browser Element）；附件胶囊支持点击弹出 `ImageViewer` 大图预览与删除。
- **语音输入与实时语音**：
  - **听写（Dictation）**：录音中覆盖底部输入栏显示 `VolumeMeter` + `MM:SS` 计时，提供取消、插入草稿、插入并发送、失败重试。
  - **实时双向语音（Realtime Voice）**：16kHz 16-bit PCM 流式收发、防息屏、思考提示音与有序音频播放队列；悬浮条提供 `VolumeMeter`、静音/取消静音、停止（同步取消运行中 Turn）。

#### G. 右侧 / 底部分屏工作台面板（`src/panels/`）
1. **终端 Tabs（`src/panels/terminal/`）**：
   - 主体使用 `tyray-nsh-ui` `<TerminalTabs>`（原生支持最多 3 路分屏并排、后台新输出小圆点提醒、重命名、主题/字号同步、桌面快捷键），底层通过 `TerminalConnect` 桥接 Ait Daemon PTY RPC/WebSocket。
   - 支持 Host 配置的 **Terminal Profiles** 新建、只读共享终端屏蔽输入、移动端底部虚拟按键条（`Esc` / `Tab` / `Ctrl` / 方向键）。
   - **Workspace Scripts & Services**：顶栏拆分按钮（桌面）与菜单子页（移动）管理项目脚本与常驻服务（启动/停止/重启、状态灯与退出码、查看终端、打开/复制服务 URL）。
2. **Diff 审查（`src/panels/diff/`）**：
   - 基于 NSH 原生 `<DiffView>` 实现 `changes_tree`（Explorer 树）、`working_diff`（左侧可折叠 `ChangedFilesTree` + 右侧 `<DiffView>`；移动端提供悬浮 `JumpToFile` 按钮）、`commit_diff`、`turn_file_diff`、`pull_request`（CI 流水线检查环 + 活动流）。
   - 3 种比对模式：`uncommitted` / `base` / `all`（按原版 Ait 设计，无独立暂存区 stage/unstage 视图）。
   - 视图开关：`layout="split" | "unified"`（移动端强制 `unified`）、`ignoreWhitespace`、`softWrap`、折叠/展开全部文件、基准分支/当前分支切换、单文件/文件夹 Revert（丢弃更改，带破坏性确认）。
   - 仓库级 `GitActionsSplitButton`（Commit / Pull / Push / Rebase / PR / Merge PR / Auto-merge / Merge branch / Reset workspace）。
   - **行内代码审查评论（Review Comments）**：点击 Diff 行号弹出评论浮层/表单，按 `(server, workspace, mode, baseRef, ignoreWhitespace)` 持久化草稿；右下角悬浮 **"Send N review comments"** 按钮，附带 ±3 行上下文打包为 `review` 附件发给目标 Agent。
3. **代码查看与编辑（`src/panels/editor/` — 明确砍掉 Vim 模式！）**：
   - 使用 NSH 原生 `<Editor>`（支持 50+ 语言语法高亮、多光标、代码折叠、软换行、诊断波浪线、搜索替换），**相比原版 Electron-only CodeMirror 6，现已在六端（含 iOS/Android）全部实现原生编辑能力**！
   - 保留原版 `FilePane` 全部能力：工具栏（文件大小、行数、脏标记/保存中/错误态、光标 `Ln X, Col Y`、Markdown/HTML 的 `Preview / Source` 分段切换）、`Mod+F` 查找替换栏、实时文件监听 + 防抖自动保存 + `Mod+S` 立即保存 + 外部冲突横幅（`FileConflictAlert`：Reload / Overwrite / Deleted / Retry）；图片用 `ImageViewer`、Markdown 用 `TextView`、HTML 用沙盒 `WebView`、二进制/PDF 显示预览或下载。
   - **彻底移除清单（严禁出现）**：不引入 `@replit/codemirror-vim`；删除 `AppSettings.vimKeybindings`；删除 Settings 中仅含 Vim 开关的 `editor` 分类；删除工具栏 `vimMode`（NORMAL/INSERT/VISUAL）角标；删除所有 `vim*` i18n 键。
4. **文件树与快速打开（`src/panels/files/`）**：
   - 使用 `shadcn-nsh` `<Tree>` 虚拟化懒加载目录树，持久化各工作区展开路径。
   - 工具栏：排序（name / modified / size）、显示隐藏文件、新建文件、新建文件夹、刷新；行内创建/重命名输入；右键完整菜单（新建、折叠、打开、外部编辑器打开、侧栏打开、复制路径/相对路径、在访达/资源管理器显示、下载、添加到对话、重命名、复制、删除确认）；支持拖拽文件进 Composer。按原版设计，文件树不混显 Git 状态徽章（Git 变更统一归口 Changes 树）。
   - 全局快速打开与命令中心：`shadcn-nsh` `<Command>` 弹窗（`Mod+K` / `search-files`）统一检索工作区、Agent、文件与快捷操作。
5. **Notepad 工作区笔记本（`src/panels/notebook/`）**：
   - 单例标签（`kind: "notebook"`），受 `settings.experimentalFeatures && hostFeatures.workspaceNotepad` 双门控，调用 `client.getWorkspaceNotepad(workspaceId)` 获取位于 git 仓库外的持久化 Markdown 文件，直接复用 `FilePane`（`<Editor>` + `<TextView>` 预览）。
6. **内置 Session `<WebView>` 浏览器（`src/panels/browser/`）**：
   - 借助 NSH 原生 `<WebView>`（macOS/iOS `WKWebView`、Windows `WebView2`、Linux `WebKitGTK 6.0`、Android `android.webkit.WebView`），将原版仅 Electron 可用的内置浏览器升级为全端原生组件（配合 `DockArea` 面板保活特性，切换标签不丢失页面状态）。
   - 工具栏：后退、前进、刷新/停止、智能 URL/搜索地址栏、14 种设备视口预设（Responsive / iPhone / Pixel / Galaxy / iPad / Surface / Laptop / Desktop 1080p & 1440p，固定预设居中带边框渲染）、元素标注选取器（通过 `injectJavaScript` + `window.nsh.postMessage` 回传选择器/DOM 节点，附加 `browser_element` 评论至 Composer）、元素截图与代理自动化桥接（运行自动化命令时叠加 `<AgentCursor />` 动效光标）。
   - 隔离与安全：支持 `incognito` 与 `allowOrigin`/`allowNavigation` 约束，远程 Host 经守护进程中继代理访问远端 `localhost` 服务，并提供“清除浏览数据”入口。

#### H. 设置、定时任务与用量监控（`src/settings/`, `src/usage/`, `src/schedules/`）
- **设置页布局**：Desktop 用 `<SplitView>` 左右主从分栏（左 300pt 导航含 App 分区 + `HostPicker` + Host 分区，右详情）；Mobile 用 `<NavStack>` 堆栈推入。
  - **App 分区（10 项，已砍掉 `editor` Vim 项）**：`general`（默认发送行为、语言、服务 URL 打开方式、终端回滚行数、浏览器偏好与清除数据）、`online-service`、`appearance`（**主题热切换中心**：内置 ELY 22 色板 + 自定义 shadcn/tweakcn JSON 导入弹窗 + 明暗/跟随系统 + 工具细节密度 + 思考自动展开 + 侧栏导航排序 + 界面/正文/代码字号与字体 + 正文最大宽度 + 实时预览）、`layout`（各来源打开到 main/side/explorer 规则）、`shortcuts`（5 大分组 + `ShortcutInput` 实时录键/清除/重置）、`notifications`、`permissions`（桌面系统权限）、`devices`、`diagnostics`（音频测试 + 脱敏诊断报告导出）、`about`（版本、更新日志、实验性功能、基于 `nsh/updater` 的自动更新通道 `stable|beta`、Host 版本对齐检查）。
  - **Host 分区（11 项）**：`host`（身份/状态/本地 Daemon 启停重启与日志查看）、`projects`（项目与脚本/服务配置）、`connections`（端点延迟探测、Online Service 同步、Host Sharing、删除 Host）、`access-rules`、`agents`（工具注入、Peers、浏览器自动化开关、后台通知、Prompt 建议、追加 System Prompt、Skills、Agent Profiles）、`metadata`（分支/提交/PR/标题生成模型）、`workspaces`（合并自动归档、Worktrees）、`storage`（磁盘占用与清理）、`providers`（异常/可用/未安装分组、开关、ACP 目录安装、`ProviderDiagnosticSheet` 模型勾选策展/自定义模型/预设/认证）、`usage`、`terminals`（自定义 Terminal Profiles 增删改排序）。
- **Provider 用量监控（`src/usage/`）**：
  - `UsageSettingsPage`：每个 Provider/账号卡片含计划徽章、强制刷新、限额窗口条 `UsageWindowBar`（已用/剩余切换、重置倒计时、耗尽预警 `runsOutAt`，点击窗口行可 **Pin** 到状态栏与侧栏）、余额条 `UsageBalanceBar`；历史用量区使用 `nsh/base/plot`（`<Plot>` + `<Bar>` + `<Line>`）绘制按日 Token 曲线及 Provider/Model 明细表。
  - 外显位：桌面底部 `StatusBar` 置顶项、移动端侧栏底部自适应 `UsageSidebarItem`，以及 macOS 菜单栏 `Tray`（通过 `nsh/desktop` `Tray.set` 弹出状态摘要）。
- **定时任务（`src/schedules/`）**：
  - 全局 `/schedules` 与工作区 `schedule` 单例标签：按 `upcoming | paused | completed` 分组列表、Host 过滤、5 套内置模板（`nightly-test-heal`, `pr-gatekeeper`, `domain-radar`, `weekly-work-draft`, `docs-freshness`）、`CadenceEditor`（固定间隔 `every` + 可视化/自定义 `cron` + 未来触发时间预览 + 时区）、目标工作区/模型快照配置。
  - *注*：原版无独立用户可见“Heartbeat 设置页”，仅保留后台客户端活跃度心跳服务（15s 轮询上报当前聚焦会话以抑制重复推送），归入 `src/runtime/activity-heartbeat.ts`。

---

## 5. 零冲突并行施工目录拆分（Zerg Sharding Map）

为让下一波多位 **Sonnet 5.6** 与 **Gemini Neon** Coding Agents **100% 零文件冲突并行 rush**，采用 **“Wave 0 冻结契约 → Wave 1 六分片并行施工 → Wave 2 装配验真”** 三段式架构。

### 5.1 完整目录树与分片归属（Ownership Map）

```text

├── nsh.json                       [Wave 0 - Foundation]
├── tsconfig.json                  [Wave 0 - Foundation]
├── App.tsx                        [Wave 0 - Foundation]
└── src/
    ├── contracts/                 [Wave 0 - FROZEN! Wave 1 全员只读]
    │   ├── index.ts               # 统一重导出
    │   ├── models.ts              # Host / Workspace / Agent / StreamItem / Permission / Schedule / Usage 核心领域类型
    │   ├── panels.ts              # WorkspaceTabTarget, PanelRegistration, PanelProps, DockPanelId 协议
    │   ├── stores.ts              # 只读信号访问器 + 动作分发接口（StorePort）
    │   ├── transport.ts           # DaemonClientPort（RPC / Event / PTY / File / Git / Usage 抽象桩）
    │   └── commands.ts            # CommandRegistryPort（跨分片注册快捷键与 Command Center 条目）
    ├── theme/                     [Wave 0 - Foundation]
    │   ├── surface-gate.ts        # 六端材质硬分流（Apple Liquid Glass vs Non-Apple 1px Flat）
    │   ├── theme-bus.ts           # shadcn/tweakcn/ELY JSON 热切换总线
    │   ├── default-theme.json     # 首帧默认主题（ELY zinc）
    │   └── presets/ely/           # 静态拷贝的 22 份 ELY JSON 色板 + index.ts
    ├── ui/                        [Wave 0 - Foundation]
    │   ├── index.ts               # 业务唯一 UI 出口（统一封装 shadcn-nsh / nsh-shadcn / tyray-nsh-ui）
    │   ├── questionnaire.tsx      # nsh-shadcn Questionnaire 适配封装
    │   ├── surface-frame.tsx      # 强制经由 surface-gate.ts 的 <FloatingChrome> / <ReadingCanvas>
    │   └── lib/
    │       ├── haptics.ts         # vendored shadcn-nsh haptics
    │       └── press-stretch.tsx  # vendored shadcn-nsh press-stretch
    │
    ├── shell/                     [Shard A - Shell & Sidebar Agent]
    │   ├── AppShell.tsx           # 桌面 SplitView+DockArea / 平板 / 移动 AdaptiveNav+SheetStack
    │   ├── TitleBarChrome.tsx     # 桌面隐藏标题栏、拖拽区、窗口控制避让
    │   ├── StatusBar.tsx          # 桌面底部状态栏（Host / Workspace / Session / Usage / Version）
    │   ├── CompactHeader.tsx      # 移动端悬浮头 + Tab Switcher Sheet + Overflow Menu
    │   └── SheetStack.tsx         # 移动端 92% 堆叠 Sheet（子 Agent / 文件）
    ├── sidebar/                   [Shard A - Shell & Sidebar Agent]
    │   ├── LeftSidebar.tsx        # 可缩放侧栏（Project/Status 分组、Pinned、Super Workspace）
    │   ├── WorkspaceRow.tsx       # 状态环/图标、Diff/时间、MetaRow、右键菜单
    │   ├── DisplayPrefsMenu.tsx   # 显示偏好、筛选、Label 管理器
    │   └── NewWorkspaceFlow.tsx   # 新建 Workspace 隔离模式向导 + 归档恢复弹窗
    │
    ├── hosts/                     [Shard B - Hosts, Settings, Usage & Schedules Agent]
    │   ├── HostPicker.tsx         # HostPicker / HostFilter / HostChooserModal / HostStatusDot
    │   └── AddHostModals.tsx      # AddHostMethodModal（Direct TCP / Account Relay / Remote SSH）
    ├── settings/                  [Shard B - Hosts, Settings, Usage & Schedules Agent]
    │   ├── SettingsShell.tsx      # 桌面 SplitView / 移动 NavStack 主从设置容器
    │   ├── AppSettingsPages.tsx   # General / OnlineService / Appearance(主题总线+JSON导入) / Layout / Shortcuts / Notifications / Permissions / Devices / Diagnostics / About（无 Vim！）
    │   ├── HostSettingsPages.tsx  # Host / Projects / Connections / AccessRules / Agents / Metadata / Workspaces / Storage / Terminals
    │   └── ProvidersPage.tsx      # Provider 分组、ACP 目录、ProviderDiagnosticSheet 模型策展
    ├── usage/                     [Shard B - Hosts, Settings, Usage & Schedules Agent]
    │   ├── UsageSettingsPage.tsx  # UsageCard / UsageWindowBar(Pin+预警) / UsageBalanceBar / Plot 历史图
    │   └── UsageWidgets.tsx       # StatusBar UsageItems / Sidebar UsageItem / macOS Tray 发布器
    ├── schedules/                 [Shard B - Hosts, Settings, Usage & Schedules Agent]
    │   ├── SchedulesView.tsx      # 全局与工作区定时任务列表
    │   └── ScheduleFormSheet.tsx  # 5 模板 + CadenceEditor (every/cron/preview/timezone)
    │
    ├── stream/                    [Shard C - Stream, Trace & Approvals Agent]
    │   ├── AgentStreamView.tsx    # 全高折射滚动容器 + MessageScroller 双车道时间线 + 查找 + 大纲
    │   ├── MessageTurn.tsx        # UserMessage(Rewind/Copy) + AssistantTurn(TextView streaming + CodeBlock)
    │   ├── ThinkingTrace.tsx      # Turn 分组 Thinking + overview/detailed Trace
    │   ├── ToolDetailViews.tsx    # 10 类 ToolCallDetail 渲染器 + Mobile ToolCallSheet
    │   └── TurnChangesFooter.tsx  # TurnChangesCard + Running/Completed TurnFooter + Fork 菜单
    ├── approvals/                 [Shard C - Stream, Trace & Approvals Agent]
    │   ├── PermissionCard.tsx     # RetainedPermissions + tool/plan/question 三态分发 + uncertain 恢复
    │   ├── QuestionCard.tsx       # 对接 src/ui/questionnaire.tsx（自动跳题/字母快捷键/Dismiss语义）
    │   ├── PlanCard.tsx           # 可折叠 Markdown 计划审批卡
    │   └── BtwSidePanel.tsx       # /btw 非阻塞旁路提问浮层
    │
    ├── composer/                  [Shard D - Composer, Subagents & Voice Agent]
    │   ├── ComposerBar.tsx        # 悬浮玻璃门禁输入槽 + tyray Mentions(@files, /commands) + 历史回溯 + 全屏
    │   ├── AgentControls.tsx      # ModelBrowser + ThinkingFooter + ModeCombobox + Speed + Features + Mobile Sheet
    │   ├── QueueDock.tsx          # HostQueueDock（编辑/Steer/撤回）+ 客户端降级队列
    │   └── AttachmentsTray.tsx    # 图片/文件/Forge/Quote/Review/BrowserElement 胶囊 + ImageViewer
    ├── subagents/                 [Shard D - Composer, Subagents & Voice Agent]
    │   └── SubagentsTrack.tsx     # Composer 上方状态胶囊 + 子 Agent 列表 + Guide/Stop/Detach/ArchiveFinished
    ├── voice/                     [Shard D - Composer, Subagents & Voice Agent]
    │   ├── DictationOverlay.tsx   # VolumeMeter + 计时 + 插入/发送/重试
    │   └── RealtimeVoiceBar.tsx   # 实时语音状态条（静音/停止/音量）
    │
    ├── panels/
    │   ├── terminal/              [Shard E - Developer Workbench Agent]
    │   │   ├── TerminalPanel.tsx  # tyray TerminalTabs + PTY TerminalConnect 适配 + 移动虚拟键条
    │   │   └── ScriptsMenu.tsx    # Workspace Scripts & Services 启停/日志/服务 URL 菜单
    │   ├── diff/                  [Shard E - Developer Workbench Agent]
    │   │   ├── DiffPanel.tsx      # working_diff / changes_tree / commit_diff / turn_file_diff / pull_request
    │   │   ├── GitActionsMenu.tsx # GitActionsSplitButton + 分支/基准切换 + 单文件 Discard
    │   │   └── ReviewComments.tsx # 行内审查评论表单 + 草稿存储 + "Send N review comments" 浮钮
    │   ├── editor/                [Shard E - Developer Workbench Agent]
    │   │   ├── FilePanel.tsx      # NSH 原生 <Editor>（零 Vim！）+ Find/Replace + 自动保存 + FileConflictAlert
    │   │   └── FilePreviews.tsx   # Markdown/HTML Preview 切换 + ImageViewer + Binary/PDF 占位
    │   ├── files/                 [Shard E - Developer Workbench Agent]
    │   │   ├── FileTreePanel.tsx  # shadcn-nsh <Tree> 懒加载文件树 + 排序/隐藏/新建/重命名/完整右键菜单
    │   │   └── QuickOpenModal.tsx # shadcn-nsh <Command> 全局搜索与快速打开文件
    │   ├── notebook/              [Shard E - Developer Workbench Agent]
    │   │   └── NotebookPanel.tsx  # 双门控工作区 Markdown 笔记本（复用 FilePanel）
    │   └── browser/               [Shard F - Browser & Runtime Agent]
    │       ├── BrowserPanel.tsx   # NSH 原生 <WebView> + 地址栏 + 14 设备视口预设 + 清除数据
    │       └── BrowserBridge.tsx  # JS 桥接元素标注器 + 截图 + Agent 自动化 <AgentCursor />
    │
    └── runtime/                   [Shard F - Browser & Runtime Agent]
        ├── host-runtime.ts        # 5 协议连接状态机 + 自适应延迟探测
        ├── store-impl.ts          # 实现 contracts/stores.ts 全部响应式 signals（batch/computed）
        ├── panel-registry.ts      # 汇总装配 A/B/C/D/E/F 所有 PanelRegistration（仅 Wave 2 接线）
        └── activity-heartbeat.ts  # 15s 后台客户端活跃度心跳服务
```

### 5.2 统一类型桩接口（Wave 0 冻结契约 `src/contracts/`）

所有 Wave 1 并行 Agent **只依赖 `src/contracts/`、`src/theme/`、`src/ui/`**，彼此**零直接跨目录导入**。以下核心接口在 Wave 0 一次性落盘锁定：

```ts
// src/contracts/panels.ts
import type { JSX } from "nsh";

export type WorkspaceTabTarget =
  | { kind: "new_tab" }
  | { kind: "draft"; draftId: string }
  | { kind: "agent"; agentId: string }
  | { kind: "provider_subagent"; parentAgentId: string; subagentId: string }
  | { kind: "terminal"; terminalId: string }
  | { kind: "browser"; browserId: string }
  | { kind: "changes_tree" }
  | { kind: "files" }
  | { kind: "pull_request" }
  | { kind: "schedule" }
  | { kind: "notebook" }
  | { kind: "settings"; section?: string }
  | { kind: "file"; path: string; lineStart?: number; lineEnd?: number }
  | { kind: "working_diff"; focusPath?: string }
  | { kind: "turn_file_diff"; turnId: string; path: string }
  | { kind: "commit_diff"; sha: string };

export type PanelHostZone = "center" | "right" | "bottom";

export interface PanelRenderContext {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly panelId: string;
  readonly target: WorkspaceTabTarget;
  readonly openTarget: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
  readonly closeSelf: () => void;
}

export interface PanelRegistration<K extends WorkspaceTabTarget["kind"] = WorkspaceTabTarget["kind"]> {
  readonly kind: K;
  readonly allowedZones: readonly PanelHostZone[];
  readonly singleton?: boolean;
  readonly closable?: boolean;
  readonly compactSheet?: { readonly openAsTab: boolean };
  readonly title: (ctx: PanelRenderContext) => string;
  readonly render: (ctx: PanelRenderContext) => JSX.Element;
}
```

```ts
// src/contracts/stores.ts
import type {
  Agent,
  HostProfile,
  HostRuntimeSnapshot,
  PermissionRequest,
  ScheduleEntry,
  StreamItem,
  UsageReport,
  WorkspaceDescriptor,
} from "./models";
import type { PanelHostZone, WorkspaceTabTarget } from "./panels";

/**
 * 所有业务分片消费的唯一响应式数据端口（均返回 NSH signal/computed 读取结果）。
 * Wave 1 开发期自带内存 Mock 实现，Wave 2 无缝切换至 Shard F 的真实 Daemon 绑定。
 */
export interface AitStorePort {
  // Hosts
  readonly hosts: () => readonly HostProfile[];
  readonly hostSnapshot: (serverId: string) => HostRuntimeSnapshot | undefined;
  readonly activeServerId: () => string | null;
  selectHost(serverId: string): void;

  // Workspaces
  readonly workspaces: () => readonly WorkspaceDescriptor[];
  readonly activeWorkspaceId: () => string | null;
  selectWorkspace(serverId: string, workspaceId: string): void;

  // Agents & Stream
  readonly agentsForWorkspace: (workspaceId: string) => readonly Agent[];
  readonly agentById: (agentId: string) => Agent | undefined;
  readonly streamForAgent: (agentId: string) => {
    readonly tail: readonly StreamItem[];
    readonly head: readonly StreamItem[];
    readonly hasOlder: boolean;
  };
  readonly pendingPermissions: (agentId: string) => readonly PermissionRequest[];

  // Panels / Navigation
  openWorkspaceTarget(target: WorkspaceTabTarget, zone?: PanelHostZone): void;
  openSettings(section?: string, serverId?: string): void;

  // Attachments / Review Handoff (跨 Diff / Files / Browser -> Composer)
  addComposerAttachment(agentOrDraftId: string, attachment: unknown): void;

  // Usage & Schedules
  readonly usageReports: (serverId: string) => readonly UsageReport[];
  readonly schedules: (serverId?: string) => readonly ScheduleEntry[];
}
```

```ts
// src/contracts/transport.ts
import type { TerminalConnect } from "tyray-nsh-ui";

/** 供各业务分片调用的 Daemon 动作接口（屏蔽 TCP / Socket / Pipe / SSH / Relay 差异） */
export interface DaemonClientPort {
  sendPrompt(agentId: string, payload: { text: string; attachments?: unknown[]; mode?: "send" | "queue" | "steer" }): Promise<void>;
  cancelAgent(agentId: string, opts?: { keepQueue?: boolean }): Promise<void>;
  respondPermission(agentId: string, requestId: string, response: Record<string, unknown>): Promise<void>;
  setAgentMode(agentId: string, modeId: string): Promise<void>;
  setAgentModel(agentId: string, modelId: string, thinkingOptionId?: string): Promise<void>;
  guideSubagent(parentAgentId: string, subagentId: string, text: string): Promise<void>;
  stopSubagent(parentAgentId: string, subagentId: string): Promise<void>;
  listDirectory(workspaceId: string, dirPath: string): Promise<readonly { path: string; name: string; isDir: boolean; size?: number; modifiedAt?: number }[]>;
  suggestPaths(workspaceId: string, query: string, opts?: { includeFiles?: boolean; includeDirectories?: boolean }): Promise<readonly string[]>;
  readFile(workspaceId: string, path: string): Promise<{ content: string; revision: string; modifiedAt: number; binary?: boolean }>;
  writeFile(workspaceId: string, path: string, content: string, expectedRevision?: string): Promise<{ revision: string; modifiedAt: number }>;
  getDiff(workspaceId: string, mode: "uncommitted" | "base" | "all", opts?: { ignoreWhitespace?: boolean }): Promise<{ patch: string }>;
  discardChanges(workspaceId: string, paths: readonly string[]): Promise<void>;
  createTerminalConnect(workspaceId: string, terminalId: string): TerminalConnect;
  getWorkspaceNotepad(workspaceId: string): Promise<{ directory: string; path: string }>;
}
```

### 5.3 并行施工调度表（推荐模型分工）

| 阶段 | 分片 | 负责目录（独占写权限） | 推荐模型 | 验收门槛 |
|---|---|---|---|---|
| **Wave 0** | Foundation | `nsh.json`, `tsconfig.json`, `App.tsx`, `src/contracts/*`, `src/theme/*`, `src/ui/*` | Gemini Neon | `nsh check` 通过；`surface-gate.ts` 与 `theme-bus.ts` 单测绿灯；Mock `AitStorePort` 可驱动空壳启动 |
| **Wave 1** | **Shard A** | `src/shell/*`, `src/sidebar/*` | Sonnet 5.6 | 六端自适应外壳 + Workspace 树（Project/Status/Pinned/Filter/Menu/New/Recover）`nsh check` 0 警告 |
| **Wave 1** | **Shard B** | `src/hosts/*`, `src/settings/*`, `src/usage/*`, `src/schedules/*` | Sonnet 5.6 | 5 协议添加 Host + 全部 App/Host 设置页（无 Vim）+ JSON 主题热切换 UI + Plot 用量图 + 定时任务 |
| **Wave 1** | **Shard C** | `src/stream/*`, `src/approvals/*` | Gemini Neon | 双车道流式 `TextView` + Turn Thinking + `overview/detailed` `Trace` + 10 类工具详情 + `nsh-shadcn` `Questionnaire` + `PlanCard` + `/btw` |
| **Wave 1** | **Shard D** | `src/composer/*`, `src/subagents/*`, `src/voice/*` | Sonnet 5.6 | Apple 悬浮液态玻璃 / Non-Apple 1px Composer + `tyray` `Mentions(@,/)` + 模型/模式/思考档位 + 双队列坞 + `SubagentsTrack` + 语音覆盖层 |
| **Wave 1** | **Shard E** | `src/panels/{terminal,diff,editor,files,notebook}/*` | Gemini Neon | `tyray` `TerminalTabs` + Scripts + `DiffView`(3 模式+行内 Review Comments+Git 动作) + 原生 `Editor`(0 Vim) + `Tree` + `Command` + Notepad |
| **Wave 1** | **Shard F** | `src/panels/browser/*`, `src/runtime/*` | Sonnet 5.6 | 原生 `WebView` 浏览器(14 视口+元素标注+`<AgentCursor />`) + 真实 Daemon 传输与 `AitStorePort` 实现 |
| **Wave 2** | Integration | `src/runtime/panel-registry.ts`, `App.tsx` 接线 | Gemini Neon | 全量 `nsh check`、`nsh test`，并在 macOS 26 / iOS / Android / Windows / Web 验证材质分流（Android 0 AGSL 玻璃）与主题热切 |

---

## 6. 架构红线与自动化守卫建议

建议在 repository root 根目录补充轻量检查脚本（CI 与提交前运行），零成本锁死关键红线：
1. **禁 React / Solid 守卫**：正则扫描 `src/` 禁止出现 `from "react"`、`from "solid-js"`、`useState(`、`useEffect(`、`useMemo(`、`useCallback(`、`useRef(`。
2. **禁绕过材质门禁守卫**：除 `src/theme/surface-gate.ts` 与 `src/theme/theme-bus.ts` 外，禁止任何 `.tsx`/`.ts` 出现 `glassEffect`、`backdropFilter`、`backdrop-blur`、`glass-clear` 或裸 `class="... glass ..."`。
3. **禁 Vim 模式守卫**：禁止出现 `codemirror-vim`、`vimKeybindings`、`vimMode`。
4. **禁重复主题写入守卫**：除 `src/theme/theme-bus.ts` 外，禁止调用 `setTheme(`、`selectTheme(`、`applyTheme(`。
5. **NSH 原生静态校验**：所有分片合入前必须通过 `nsh check`（同时校验 TypeScript 类型与全量静态 Tailwind class 合法性）。
