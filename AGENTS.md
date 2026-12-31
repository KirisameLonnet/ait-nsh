# Ait NSH Client (repo root) — AI Coding Agent 开发铁律与标准模板

> **目标读者**：所有并行编写 repository root TSX/TS 代码的 AI Coding Agents。
> **基准框架**：`longbridge/nsh` **v0.12.0+**（无 React、无 Virtual DOM、无浏览器 DOM，底层为原生 Rust 响应式图 + Taffy 布局 + 六端原生视图）。
> **违反以下任意一条铁律，都会导致静默不更新、运行时崩溃或构建报错。写代码前必须逐条核对！**

---

## 一、NSH 0.12 TSX 十大语法铁律（严禁写成 React！）

### 铁律 1：严禁使用任何 React Hooks 或 `solid-js` 导入
NSH 不是 React，也不是网页。以下导入与 API **全部禁止**，构建器也会直接拒绝 `solid-js`：
- ❌ 严禁：`useState`, `useEffect`, `useMemo`, `useCallback`, `useRef`, `useContext`, `useReducer`, `React.*`, `from "react"`, `from "solid-js"`
- ✅ 必须从 `"nsh"` 导入原生响应式原语：

```ts
import {
  signal,          // 可变信号: const x = signal(0); x(); x.set(1); x.update(n => n + 1);
  computed,        // 派生缓存: const d = computed(() => x() * 2); (也支持 computed(async ({ signal }) => ...))
  linkedSignal,    // 可手动覆盖、上游变化自动重置的派生信号
  effect,          // 副作用: 仅追踪同步读取；可返回清理函数或调用 cleanup()
  resource,        // 异步资源: posts(), posts.loading(), posts.error(), posts.state(), posts.refetch(), posts.mutate()
  cleanup,         // 注册清理回调（组件销毁或 effect 重跑前触发）
  batch,           // 合并多次 signal.set 为一次通知（事件回调内默认已 batch）
  untracked,       // 读取信号但不建立订阅
  context,         // 上下文: const Ctx = context(defaultVal); <Ctx.Provider value={...}>
  split,           // 拆分 props 同时保留响应式 getter: const [own, rest] = split(props, ["label"])
  ErrorBoundary,   // 错误边界: <ErrorBoundary fallback={(err, reset) => ...}>
  Loading,         // 异步首次加载边界: <Loading fallback={...}>
} from "nsh";
```

### 铁律 2：组件函数只执行一次（NO Re-render！）
组件函数在挂载时**仅运行一次**用于构建原生节点树，函数体本身**不追踪**信号读取：
- ❌ **致命错误 1（解构 props）**：
  ```tsx
  // ❌ 错误：title 在创建时被读死一次，父组件更新 props 时永不刷新！
  function Badge({ label, color }: { label: string; color?: string }) {
    return <Text>{label}</Text>;
  }
  ```
- ✅ **正确写法**：参数始终写 `props`，在 JSX 表达式、`computed`、`effect` 或闭包内读取 `props.xxx`；透传剩余 props 时必须用 `split(props, [...])`：
  ```tsx
  function Badge(props: { label: string; color?: string }) {
    return (
      <View class="rounded-full bg-muted px-2.5 py-1">
        <Text class="text-xs font-semibold text-foreground">{props.label}</Text>
      </View>
    );
  }
  ```
- ❌ **致命错误 2（在组件体顶层解包信号）**：
  ```tsx
  // ❌ 错误：count() 在组件体里被读成静态数字，点击后 UI 永不更新！
  function BadCounter() {
    const count = signal(0);
    const n = count();
    return <Text>{n}</Text>;
  }
  ```
- ✅ **正确写法**：在 JSX 内直接调用 `count()`，或包成函数 `const label = () => \`${count()} 项\`` / `computed(() => ...)`：
  ```tsx
  function GoodCounter() {
    const count = signal(0);
    return (
      <View onPress={() => count.update((n) => n + 1)}>
        <Text>{count()}</Text>
      </View>
    );
  }
  ```
- ❌ **致命错误 3（就地修改数组/对象）**：
  TSX 信号默认用 `===` 比较，`items().push(x)` 不会触发通知！必须写入新引用：
  ```tsx
  items.update((list) => [...list, nextItem]);
  items.update((list) => list.map((it) => (it.id === id ? { ...it, done: true } : it)));
  ```
- ❌ **致命错误 4（用 `effect` 同步另一个 `signal`）**：
  严禁 `effect(() => b.set(a() * 2))`（会产生冗余 pass 或死循环错误）。改用 `computed()` 或 `linkedSignal()`。
- ❌ **致命错误 5（在事件回调 / `setTimeout` 里创建 `effect` 或 `computed`）**：
  它们没有组件 owner，将永久内存泄漏！必须在组件体顶层创建。
- ❌ **致命错误 6（在 `await` / `.then` 之后读信号）**：
  `effect()` 和 `computed(async ...)` 只追踪第一个 `await` 之前的同步读取。

### 铁律 3：严禁小写 HTML 标签，所有可见文字必须在 `<Text>` 内
- ❌ 严禁 `<div>`, `<span>`, `<p>`, `<button>`, `<input>`, `<view>`, `<text>`（NSH 编译器会直接报构建错误！）。
- ✅ 宿主原语必须大写并从 `"nsh"` 导入：`View`, `Text`, `Scroll`, `Image`, `List`, `Canvas`, `WebView`, `Video`。
- ✅ **文字必须包在 `<Text>` 内**：直接把字符串放在 `<View>` 里**不会创建原生视图，屏幕上完全不可见**！
  - `<Text>` 嵌套 `<Text>` 会被合并为富文本 inline spans（不创建额外原生视图）。
  - 注意第三方 Rust `nshm`（如 `nsh-shadcn`）组件往往用 prop 传文字（`label="..."` / `title="..."` / `text="..."`），写之前核对组件签名。

### 铁律 4：控制流必须优先用全局 `<If>` / `<Each>`，长列表必须用 `<List>`
`<If>` 和 `<Each>` 是 NSH 内置全局组件（**无需导入**，不产生额外原生视图）：
- **`<If when={cond()} else={...}>`**：仅在真假切换时重建分支；支持函数子元素接收非空 accessor：`{(u) => <Text>{u().name}</Text>}`。避免对大块子树写 `{cond() && <Heavy />}` 或三元运算符（依赖信号每次变动都会整块重建）。
- **`<Each of={items()} key={(item) => item.id}>{(item, index) => ...}</Each>`**：
  - **关键**：回调参数 `item` 和 `index` **都是信号 accessor**，必须调用 `item()` 和 `index()`！
  - 流式/按位更新的字符串列表可写 `key="index"`。
  - `<If>` 和 `<Each>` **不支持** `{...spread}` 属性，JSX 也不支持 `{...children}` 展开子元素。
- **长列表 / 聊天消息流 / 文件树**：必须用虚拟化组件 `<List each={...}>`（或 `shadcn-nsh` 的 `<MessageScroller>` / `<Tree>`），严禁用 `<Scroll>` + `<Each>` 渲染上百条节点。

### 铁律 5：Props 中的 `on*` 命名限制与事件回调
- NSH 渲染器把宿主元素上所有 `on*` 开头的属性都当作**原生事件监听器**处理并下发监听标记。
- **严禁**把布尔配置、数值或对象 prop 命名为 `on...`（例如严禁 `onDark`, `onTop` 等非函数配置，只把真正的回调函数命名为 `onXxx`）。
- 同一原则：阅读原生返回的可空值时（Rust `Option::None` 经 QuickJS 转为 `undefined` 而非 `null`），判断空值一律用 `val == null`！

### 铁律 6：Ref 写法（严禁 `useRef`，严禁 `const` 接收 ref）
```tsx
import type { InputRef } from "nsh";
import { signal } from "nsh";
import { Input } from "nsh/base";

// ✅ 方式 A：let 变量
let inputRef: InputRef | undefined;
<Input ref={inputRef} />
// 调用: inputRef?.focus()

// ✅ 方式 B：signal（需要响应式追踪 ref 时）
const inputSig = signal<InputRef>();
<Input ref={inputSig} />

// ✅ 方式 C：回调赋值
<Input ref={(node) => (inputRef = node)} />
```
- ❌ 严禁 `const inputRef = null; <Input ref={inputRef} />`（运行时会报错）。
- Ref 在组件返回前已绑定完毕，在 `effect()` 和事件回调中可直接调用。

### 铁律 7：严禁访问浏览器 DOM / Node.js 内置模块
- `tsconfig.json` 继承 `./.nsh/tsconfig.json`，`lib` 为 `ES2023`（无 DOM）。
- ❌ 严禁 `window.*`, `document.*`, `localStorage`, `HTMLElement`, `fs`, `path`, `child_process`。
- ✅ 持久化存储使用 `Storage`（from `"nsh"`）；窗口与菜单使用 `"nsh/desktop"`（先判断 `isAvailable`）；系统剪贴板/环境使用 `Clipboard` / `platform` / `windowSize` / `horizontalSizeClass` / `colorScheme`（from `"nsh"`）；快捷键使用 `keymap`（from `"nsh"`）。

### 铁律 8：样式、Tailwind 4 与语义 Token 铁律
- NSH 原生解析 Tailwind 4 `class` 与 `classList`（**不需要 `tailwind-merge`**，后写的 class 自动覆盖前面的；`style` 优先级高于 `class`）。
- NSH 默认视图布局是**列方向**（`flexDirection: "column"`），但写了 `class="flex"` 或 `display: "flex"` 时按 CSS 语义变为**行方向**（`row`）！显式写 `flex-row` 或 `flex-col` 最安全。
- **严禁硬编码颜色字面量或 Tailwind 固定色板**（❌ `bg-[#18181b]`, `bg-zinc-900`, `text-blue-500`）。
- ✅ 必须使用主题语义 Token：
  - 背景/表面：`bg-background`, `bg-card`, `bg-popover`, `bg-muted`, `bg-secondary`, `bg-accent`
  - 文本：`text-foreground`, `text-card-foreground`, `text-muted-foreground`, `text-primary`, `text-primary-foreground`, `text-destructive`
  - 边框/圆角：`border-border`, `border-input`, `ring-ring`, `rounded-(--radius)`, `rounded-md`
  - 编程读取色值（如 Canvas/图表）：`token("primary")`, `token("chart-1")`（响应式）。
- 平台专属样式/属性用 `ios={{...}}`, `android={{...}}`, `macos={{...}}`, `windows={{...}}`, `desktop={{...}}`, `web={{...}}`，以及安全区/键盘环境变量：`pt-[env(safe-area-inset-top)]`, `pb-[calc(env(keyboard-inset-height)+12px)]`。

### 铁律 9：六端材质硬门禁（严禁绕过 `surface-gate.ts`！）
- ❌ **严禁**在任何业务页面/组件里手写 `glass`、`glass-clear`、`glassEffect`、`backdropFilter`、`backdrop-blur-*`！
- 原因：NSH 0.12 在 Android 13+ 上会为 `glassEffect` 启动 AGSL `RuntimeShaderEffect` + `Picture` 重录，在 Windows/Web 上也会触发半透明模糊开销；且正文阅读画布、代码块、Diff、终端加玻璃会导致严重眼疲劳与掉帧。
- ✅ **必须**统一调用 `src/theme/surface-gate.ts` 导出的受控 API（如 `floatingChromeSurface()`, `solidReadingSurface()`）：
  - `macos | ios`：仅悬浮顶栏、悬浮输入框、侧边栏/抽屉/弹层启用原生液态玻璃（26+）与低版本磨砂自动回退 + `borderCurve: "continuous"`。
  - `windows | linux | android | web`：强制 `glassEffect: "none"`（`glass-none`）+ 无 `backdropFilter` + 清爽平面 `1px` 细边框。

### 铁律 10：多组件库选型边界与功能裁剪铁律
1. **主力 UI 组件**：统一从 `src/ui/` 封装层导入（底层由 `shadcn-nsh` 驱动）。
   - `AdaptiveNav`, `DockArea`, `DockTab`, `SplitView`, `Trace`（+ `TraceLine`/`TraceCollapsible` 等）, `Message`, `MessageScroller`, `Bubble`, `Attachment`, `CodeBlock`, `TextView`, `Editor`, `DiffView`, `Tree`, `Command`, `Dialog`, `Sheet`, `Popover`, `Menu`, `Select`, `Combobox`, `Button`, `IconButton`, `Tabs`, `Toast`, `TitleBar`, `CollapsingHeader`, `ProgressiveBlur`。
2. **多步问答 / 工具审批卡**：
   - 使用 `nsh-shadcn` 导出的 `Questionnaire` 复合组件（`Questionnaire`, `QuestionnaireProgress`, `QuestionnaireItem`, `QuestionnaireTitle`, `QuestionnaireDescription`, `QuestionnaireChoices`, `QuestionnaireChoice`, `QuestionnaireInput`, `QuestionnaireError`, `QuestionnaireActions`, `QuestionnairePrevious`, `QuestionnaireSkip`, `QuestionnaireNext`, `QuestionnaireSubmit`），注意文本使用 `label` / `title` / `text` props，不用字符串 children。
3. **多标签终端 & `@` / `/` 补全输入**：
   - 使用 `tyray-nsh-ui` 导出的 `TerminalTabs` 与 `Mentions`（支持 `items={{ "@": fileItems, "/": commandItems }}`）。
   - ❌ **绝对禁止调用 `tyray-nsh-ui` 的 `applyTheme()`**！主题切换唯一入口是 `src/theme/theme-bus.ts`（它会通过 `shadcn-nsh/theme` 的 `selectTheme()` 原子同步 NSH 底层 `setTheme()`，所有三个组件库的 Tailwind Token 会同时生效）。
4. **代码编辑器明确砍掉 Vim 模式**：
   - ❌ 严禁引入、移植或模拟任何 Vim 模式（`vimMode`、normal/insert/visual 状态机、vim keymap、状态栏模式指示）。直接使用 NSH 原生 `Editor`（支持多光标、语法高亮、折叠、查找替换、诊断、标准 IDE 快捷键）。

### 铁律 11：视觉克制与「比原版更干净」设计规范（杜绝“全是字”文字墙！）
> **核心病因**：原版同类工具最容易被吐槽「全是字」，症结不在长文本对话本身，而在**非长文本对话的 UI 组件**（侧栏、顶栏、工具栏、状态栏、设置项、菜单、审批卡、折叠 Trace、空状态）里塞了过多解释文字且字距/行距过密。全分片必须严格执行以下硬标准：

1. **非正文 UI 严格文案预算（Copy Budget）**：
   - **按钮 / Tab / 菜单项 / 分段控件**：1–2 个短词，严禁句子级文案；图标能自解释的低频操作一律用图标按钮 + Tooltip。
   - **侧栏 Workspace 行**：标题强制单行截断（`numberOfLines={1}`）；副行默认只留 1–2 个极短 token（如短分支名 / `+N -M`），其余信息收进悬停/右键菜单或按需开启，绝不把项目名 + Host + 分支 + PR 标题 + CI 句子 + 多标签全铺在窄栏里。
   - **折叠态 Tool Trace**：严格单行 `[图标] 动词 + 短目标`（如 `Edit theme-bus.ts`）+ 极淡耗时，严禁在折叠态泄漏命令全文、长路径或 JSON 片段。
   - **设置页 / 审批卡 / 空状态**：标题直白自解释，能不写副标题就不写；确需说明时最多 1 行短句，严禁大段说明书式引导文或横幅。
2. **非正文 UI 字距、行高与留白呼吸感**：
   - 禁止同权重文字上下紧贴堆叠：主标签（`text-foreground font-medium`）与次要短信息（`text-muted-foreground text-xs`）必须通过字号、色阶与间距（至少 `gap-1` / 行内 `gap-2`）拉开层次。
   - 列表行与表单控件保证充足垂直呼吸（列表行 `py-2` 以上、区块间距 `gap-4`–`gap-6`、图标与文字 `gap-2`），给文字四周留白，让界面“透气”而不是密密麻麻。
3. **去框化（Zero Box-in-Box）**：禁止卡片嵌套卡片、禁止双层叠加边框。优先用留白与轻表面层级（`bg-background` → `bg-card` / `bg-muted`）区隔，分割线每处仅保留单条极细线（`border-border`）。
4. **纯净阅读主画布**：把文字密度只留给真正的聊天正文与代码编辑器；对话流保持居中舒适列宽（`760–820pt`）、充裕段距，工具默认 `overview` 单行折叠，思考块默认收起。
5. **克制灵动动效**：仅在因果交互处使用轻度物理弹簧（`SpringReveal` 6–8pt 轻入场、按钮/胶囊微压反馈），并无条件尊重 `reduceMotion()`。

---

## 二、`nsh.json` 规范与项目配置模板

`nsh.json` 必须遵守 NSH 0.12 schema（所有键均经源码核验）：

```json
{
  "name": "Ait",
  "id": "dev.ait.client",
  "version": "0.1.0",
  "build": 1,
  "nsh": ">=0.12",
  "entry": "App.tsx",
  "theme": "src/theme/default-theme.json",
  "appearance": "system",
  "window": {
    "title": "Ait",
    "defaultSize": { "width": 1360, "height": 860 },
    "minSize": { "width": 380, "height": 560 },
    "titleBar": { "style": "hidden" }
  },
  "application": {
    "quitMode": "platform"
  },
  "statusBar": {
    "foreground": "auto",
    "hidden": false
  },
  "singleInstance": true,
  "dependencies": {
    "shadcn-nsh": { "github": "aningdev/shadcn-nsh" },
    "nsh-shadcn": { "github": "caoxing9/nsh-shadcn" },
    "tyray-nsh-ui": { "github": "TyrayLabs/tyray-nsh-ui" }
  },
  "macos": {
    "activationPolicy": "regular"
  },
  "android": {
    "minSdk": 26,
    "targetSdk": 36
  }
}
```

`tsconfig.json`：
```json
{
  "extends": "./.nsh/tsconfig.json",
  "compilerOptions": {
    "paths": {
      "@/*": ["./src/*"]
    }
  },
  "include": ["App.tsx", "src/**/*.ts", "src/**/*.tsx"]
}
```

- 开发校验命令：
  - `nsh check`：类型检查 + 静态 Tailwind class 合法性检查 + 生成 `.nsh/types/`。
  - `nsh test`：运行 `*.test.tsx` 测试。
  - 不要编辑或提交 `.nsh/` 目录。

---

## 三、可直接照抄的标准代码模板

### 模板 1：应用入口与 `<Window>` 引导（`App.tsx`）

```tsx
import { ErrorBoundary, mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { initThemeBus } from "@/theme/theme-bus";
import { AppShell } from "@/shell/AppShell";

// 启动首帧前初始化主题总线（同步 NSH core theme + shadcn-nsh theme + 平台材质门禁）
initThemeBus();

function Root() {
  return (
    <ErrorBoundary
      fallback={(error, reset) => (
        <View class="flex-1 items-center justify-center gap-3 bg-background p-6">
          <Text class="text-base font-semibold text-destructive">
            {error instanceof Error ? error.message : String(error)}
          </Text>
          <View
            role="button"
            onPress={reset}
            class="rounded-(--radius) bg-primary px-4 py-2 active:opacity-80"
          >
            <Text class="text-sm font-medium text-primary-foreground">Retry</Text>
          </View>
        </View>
      )}
    >
      <View class="flex-1 bg-background">
        <AppShell />
      </View>
    </ErrorBoundary>
  );
}

mount(() => (
  <Window id="main">
    {() => <Root />}
  </Window>
));
```

### 模板 2：私有信号 Store（`src/state/*.ts`）

```ts
import { batch, computed, signal } from "nsh";

export interface AgentSummary {
  id: string;
  name: string;
  status: "idle" | "running" | "waiting_permission" | "error";
  unread: boolean;
}

const agentsSig = signal<AgentSummary[]>([]);
const activeAgentIdSig = signal<string | null>(null);

/** 响应式只读访问器 */
export const agents = () => agentsSig();
export const activeAgentId = () => activeAgentIdSig();
export const activeAgent = computed(() => {
  const id = activeAgentIdSig();
  return agentsSig().find((a) => a.id === id) ?? null;
});

/** 变更入口：多信号联动必须用 batch() */
export function selectAgent(id: string) {
  batch(() => {
    activeAgentIdSig.set(id);
    agentsSig.update((list) =>
      list.map((a) => (a.id === id && a.unread ? { ...a, unread: false } : a)),
    );
  });
}
```

### 模板 3：响应式组件 + `split` + `<If>` + `<Each>` + `linkedSignal`

```tsx
import type { ViewProps } from "nsh";
import { computed, linkedSignal, split, Text, View } from "nsh";
import { Button } from "shadcn-nsh";

export interface ModePickerProps extends ViewProps {
  modes: readonly { id: string; label: string }[];
  onSelect: (id: string) => void;
}

export function ModePicker(props: ModePickerProps) {
  const [own, rest] = split(props, ["modes", "onSelect", "class"]);
  // 当上游 modes 列表切换时（例如切换 Provider），自动重置为第一项
  const selectedId = linkedSignal(() => own.modes[0]?.id ?? "");
  const hasModes = computed(() => own.modes.length > 0);

  return (
    <View {...rest} class={`flex-row items-center gap-1.5 ${own.class ?? ""}`}>
      <If when={hasModes()} else={<Text class="text-xs text-muted-foreground">No modes</Text>}>
        <Each of={own.modes} key={(m) => m.id}>
          {(mode) => (
            <Button
              size="sm"
              variant={selectedId() === mode().id ? "default" : "ghost"}
              onPress={() => {
                selectedId.set(mode().id);
                own.onSelect(mode().id);
              }}
            >
              {mode().label}
            </Button>
          )}
        </Each>
      </If>
    </View>
  );
}
```

### 模板 4：异步数据加载（`resource` + `<Loading>`）

```tsx
import { Loading, resource, Text, View } from "nsh";
import { Spinner } from "shadcn-nsh";

export function UsagePanel(props: { hostId: string }) {
  const usage = resource(
    () => props.hostId || null, // 返回 null/undefined/false 时暂停请求
    async (hostId, { signal }) => {
      const res = await fetch(`http://127.0.0.1:4096/api/hosts/${hostId}/usage`, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as { used: number; limit: number };
    },
  );

  return (
    <Loading fallback={<Spinner />}>
      <If
        when={usage.error()}
        else={
          <View class="gap-1">
            <Text class="text-sm font-medium text-foreground">
              {usage()?.used ?? 0} / {usage()?.limit ?? 0}
            </Text>
          </View>
        }
      >
        {(err) => (
          <View class="gap-2">
            <Text class="text-sm text-destructive">{String(err())}</Text>
            <View role="button" onPress={usage.refetch}>
              <Text class="text-xs text-primary">Retry</Text>
            </View>
          </View>
        )}
      </If>
    </Loading>
  );
}
```

### 模板 5：流式 AI 消息 + 工具 Trace（`TextView` + `shadcn-nsh` `Trace`）

```tsx
import { View } from "nsh";
import { TextView } from "nsh/base";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "shadcn-nsh";

export function AssistantTurn(props: {
  markdown: string;
  streaming: boolean;
  tools: readonly { id: string; name: string; status: "running" | "done" | "error"; duration?: string; output?: string }[];
}) {
  return (
    <View class="gap-3 bg-background">
      {/* 1. 流式 Markdown 正文（纯色不透明阅读画布） */}
      <TextView
        markdown={props.markdown}
        selectable
        options={{ streaming: props.streaming }}
        streamingCaret={
          props.streaming ? <View class="ml-0.5 h-4 w-1.5 rounded-sm bg-primary" /> : undefined
        }
      />

      {/* 2. 工具调用 Trace */}
      <If when={props.tools.length > 0}>
        <Trace>
          <Each of={props.tools} key={(t) => t.id}>
            {(tool) => (
              <TraceCollapsible>
                <TraceCollapsibleTrigger>
                  <TraceLine status={tool().status === "done" ? undefined : tool().status}>
                    <TraceIcon />
                    <TraceTitle>{tool().name}</TraceTitle>
                    <If when={tool().duration}>
                      {(d) => <TraceDescription>{d()}</TraceDescription>}
                    </If>
                  </TraceLine>
                </TraceCollapsibleTrigger>
                <TraceCollapsibleContent>
                  {tool().output ?? ""}
                </TraceCollapsibleContent>
              </TraceCollapsible>
            )}
          </Each>
        </Trace>
      </If>
    </View>
  );
}
```

### 模板 6：多步问答卡（`nsh-shadcn` `Questionnaire`）

```tsx
import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoices,
  QuestionnaireDescription,
  QuestionnaireError,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSkip,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "nsh-shadcn";

export interface QuestionSpec {
  id: string;
  title: string;
  description?: string;
  multiple?: boolean;
  required?: boolean;
  allowFreeText?: boolean;
  options: readonly { value: string; label: string; description?: string }[];
}

export function AgentQuestionnaireCard(props: {
  questions: readonly QuestionSpec[];
  onSubmit: (answers: Record<string, string[]>) => void;
}) {
  return (
    <Questionnaire
      shortcuts="letters"
      onSubmit={(e) => {
        const mapped: Record<string, string[]> = {};
        for (const a of e.answers) mapped[a.name] = a.values;
        props.onSubmit(mapped);
      }}
    >
      <QuestionnaireProgress />
      <Each of={props.questions} key={(q) => q.id}>
        {(q) => (
          <QuestionnaireItem name={q().id} multiple={q().multiple} required={q().required}>
            <QuestionnaireTitle text={q().title} />
            <If when={q().description}>
              {(desc) => <QuestionnaireDescription text={desc()} />}
            </If>
            <QuestionnaireChoices>
              <Each of={q().options} key={(o) => o.value}>
                {(opt) => (
                  <QuestionnaireChoice
                    value={opt().value}
                    label={opt().label}
                    description={opt().description}
                  />
                )}
              </Each>
              <If when={q().allowFreeText}>
                <QuestionnaireInput
                  accessibilityLabel="Custom answer"
                  placeholder="Type a custom response…"
                />
              </If>
            </QuestionnaireChoices>
            <QuestionnaireError />
          </QuestionnaireItem>
        )}
      </Each>
      <QuestionnaireActions>
        <QuestionnairePrevious />
        <QuestionnaireSkip />
        <QuestionnaireNext />
        <QuestionnaireSubmit label="Submit" />
      </QuestionnaireActions>
    </Questionnaire>
  );
}
```

### 模板 7：`@files` / `/commands` 输入框与多标签终端（`tyray-nsh-ui`）

```tsx
import { signal, View } from "nsh";
import { Mentions, type MentionItem, TerminalTabs, type TerminalHost } from "tyray-nsh-ui";

export function ComposerInput(props: {
  files: MentionItem[];
  commands: MentionItem[];
  onSend: (text: string) => void;
}) {
  const draft = signal("");
  return (
    <Mentions
      value={draft()}
      onChange={({ value }) => draft.set(value)}
      items={{ "@": props.files, "/": props.commands }}
      placement="top"
      placeholder="Ask agent… Use @ for files, / for commands"
      onSelect={({ item, prefix }) => {
        // 可在此记录选中的文件/命令元数据
        void item;
        void prefix;
      }}
    />
  );
}

export function WorkspaceTerminals(props: { hosts: TerminalHost[] }) {
  return (
    <View class="flex-1 bg-background">
      <TerminalTabs hosts={props.hosts} defaultSplit={1} class="flex-1" />
    </View>
  );
}
```

### 模板 8：受控六端平台分支与悬浮液态玻璃门禁

```tsx
import { horizontalSizeClass, platform, Scroll, Text, View } from "nsh";
import { floatingChromeSurface, solidReadingSurface } from "@/theme/surface-gate";

export function ChatCanvas(props: { headerHeight: number; composerHeight: number; children?: any }) {
  // Apple (macos/ios): 启用原生液态玻璃 + continuous corners；
  // Non-Apple (windows/linux/android/web): 强制 glass-none + 1px 细边框
  const topBar = floatingChromeSurface("header");
  const bottomBar = floatingChromeSurface("composer");
  const canvas = solidReadingSurface();

  return (
    <View class={`relative flex-1 ${canvas.class}`} style={canvas.style}>
      {/* 全高滚动容器：Apple 端内容穿过悬浮顶栏与底部输入框，产生真实液态玻璃折射 */}
      <Scroll
        class="flex-1"
        contentStyle={{
          paddingTop: props.headerHeight + 12,
          paddingBottom: props.composerHeight + 16,
          paddingHorizontal: horizontalSizeClass() === "compact" ? 12 : 24,
        }}
      >
        {props.children}
      </Scroll>

      {/* 悬浮顶栏 */}
      <View
        {...topBar.platformProps}
        class={`absolute top-0 right-0 left-0 ${topBar.class}`}
        style={[{ height: props.headerHeight }, topBar.style]}
      >
        <Text class="text-sm font-semibold text-foreground">
          {platform.desktop ? "Desktop Header" : "Mobile Header"}
        </Text>
      </View>

      {/* 悬浮输入槽 */}
      <View
        {...bottomBar.platformProps}
        class={`absolute right-3 bottom-3 left-3 ${bottomBar.class}`}
        style={bottomBar.style}
      >
        <Text class="text-xs text-muted-foreground">Composer Slot</Text>
      </View>
    </View>
  );
}
```

---

## 四、提交前自检清单（每个 Agent 必须过一遍）

1. 是否存在 `useState` / `useEffect` / `useMemo` / `useCallback` / `useRef` / `from "react"` / `from "solid-js"`？→ **必须为 0**。
2. 是否存在组件参数解构 `function X({ a, b })` 或组件体里直接 `const v = sig()` 传给 JSX？→ **必须为 0**。
3. 是否存在小写 HTML 标签或 `<View>` 下裸写字符串？→ **必须为 0**。
4. 是否存在手写的 `glass` / `glass-clear` / `glassEffect` / `backdropFilter` / `backdrop-blur-*`（未通过 `surface-gate.ts`）？→ **必须为 0**。
5. 是否存在硬编码 hex/rgb 颜色或固定 Tailwind 色板（如 `bg-zinc-900`）？→ **必须为 0**。
6. 是否调用了 `tyray-nsh-ui` 的 `applyTheme()` 或编写了任何 Vim 模式代码？→ **必须为 0**。
7. 是否只修改了分配给自己的目录/文件，且所有跨模块引用都通过 `src/contracts/` 里的共享接口？→ **必须为是**。
8. 运行 `nsh check` 确认无类型错误、无 `unknown class` 警告。
