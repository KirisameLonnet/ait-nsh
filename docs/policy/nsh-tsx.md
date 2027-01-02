# NSH TSX 规范

改动 `App.tsx` 或 `src/` 下任何 TS/TSX 之前必读。NSH 0.12 不是 React，也没有 DOM：组件函数只执行一次，
信号驱动原生视图更新。违反下列规则的代码大多能通过构建，表现为界面静默不更新、文字不可见或内存泄漏。

API 签名以 `nsh check` 生成的 `.nsh/types/` 为准，动手前先查声明，不凭 React 或 Web 经验猜。

## 语法铁律

### 铁律 1：只用 NSH 的响应式原语

禁止 `react`、`solid-js` 的任何导入和 `useState`、`useEffect`、`useMemo`、`useCallback`、`useRef`、
`useContext`、`useReducer`。从 `"nsh"` 导入：

| 原语                                           | 用途                                                             |
| ---------------------------------------------- | ---------------------------------------------------------------- |
| `signal`                                       | 可变信号：`x()`、`x.set(1)`、`x.update((n) => n + 1)`            |
| `computed`                                     | 派生值；也接受 `async ({ signal }) => …`                         |
| `linkedSignal`                                 | 可手动覆盖、上游变化时重置的派生信号                             |
| `effect`、`cleanup`                            | 副作用与清理；`effect` 也可返回清理函数                          |
| `resource`                                     | 异步数据：`r()`、`r.loading()`、`r.error()`、`r.refetch()`       |
| `batch`、`untracked`                           | 合并通知（事件回调内默认已合并）；读取但不订阅                   |
| `context`、`split`、`ErrorBoundary`、`Loading` | 上下文、保留响应性的 props 拆分、错误边界、首次加载边界          |

### 铁律 2：组件函数只执行一次

- 不解构 props。写 `props.label`；透传其余属性用 `const [own, rest] = split(props, ["label"])`。
- 不在组件体里把信号读成常量。`const n = count()` 之后 `{n}` 永不更新；在 JSX 里写 `{count()}`，或用 `computed`。
- 不就地修改数组和对象。信号按 `===` 比较，必须写入新引用：`items.update((list) => [...list, next])`。
- 不用 `effect` 同步另一个信号，改用 `computed` 或 `linkedSignal`。
  `linkedSignal` 在上游重新计算时就会重置，即使值没变；需要保留用户选择时让上游只在真正变化时更新。
- 不在事件回调、`setTimeout` 里创建 `effect` 或 `computed`：它们没有所属组件，不会释放。
- `effect` 和异步 `computed` 只追踪第一个 `await` 之前的读取。

### 铁律 3：宿主组件大写，文字必须在 `<Text>` 内

小写 HTML 标签是构建错误。直接放在 `<View>` 里的字符串不会创建视图，屏幕上看不见。
嵌套的 `<Text>` 合并为富文本。`nsh-shadcn` 的组件用 `label`、`title`、`text` 属性传文字，不收字符串子元素。

### 铁律 4：控制流用 `<If>` 和 `<Each>`，长列表用 `<List>`

- 两者是全局组件，无需导入，不支持展开属性。避免对大块子树写 `cond() && <Heavy />` 或三元表达式：依赖每变一次就整块重建。
- `<If when={user()}>{(u) => <Text>{u().name}</Text>}</If>` 的参数是访问器。
- `<Each of={items()} key={(item) => item.id}>{(item, index) => …}</Each>` 的 `item` 和 `index` 都是访问器，必须调用。
- 对两次访问器调用做判断不会收窄类型，先算出一个值再传（见[流式消息模板](#模板-4流式消息与工具-trace)）。
- 可能上百条的内容用 `<List>`、`<MessageScroller>` 或 `<Tree>`，不用 `<Scroll>` 加 `<Each>`。

### 铁律 5：`on*` 只用于回调，空值用 `== null`

渲染器把宿主元素上所有 `on` 开头的属性当作原生事件监听。布尔、数值或对象属性不要叫 `onDark`、`onTop`。
Rust 的 `Option::None` 到 JS 是 `undefined`，判断空值一律写 `value == null`。

### 铁律 6：Ref 用 `let`、信号或回调

```tsx
let inputRef: InputRef | undefined;
<Input ref={inputRef} />;

const inputSignal = signal<InputRef>();
<Input ref={inputSignal} />;
```

`const inputRef = null` 接收 ref 会在运行时报错。组件返回前 ref 已绑定，`effect` 和事件回调里可直接用。

### 铁律 7：没有浏览器和 Node API

不能用 `window`、`document`、`localStorage`、`fs`、`path`、`child_process`。
持久化用 `Storage.getItem`／`setItem`／`removeItem`；窗口、菜单用 `"nsh/desktop"` 并先判断 `isAvailable`；
剪贴板、平台和尺寸信息用 `Clipboard`、`platform`、`windowSize`、`horizontalSizeClass`、`colorScheme`；快捷键用 `keymap`。
需要文件、进程或套接字的能力属于 `ext/`，见[无头核心](../architecture/headless-core.md)。

### 铁律 8：样式只用语义 Token

- 不写颜色字面量和固定色板（`bg-[#18181b]`、`bg-zinc-900`、`text-blue-500`）。用 `bg-background`、`bg-card`、`bg-popover`、
  `bg-muted`、`text-foreground`、`text-muted-foreground`、`text-primary`、`text-destructive`、`border-border`、`rounded-(--radius)` 等。
  需要色值时用响应式的 `token("primary")`。
- `<View>` 默认纵向排列，但写了 `flex` 后按 CSS 变为横向。显式写 `flex-row` 或 `flex-col`。
- 后写的 class 覆盖先写的，`style` 高于 `class`，不需要 `tailwind-merge`。
- 截断文字用 class `line-clamp-1`。`numberOfLines` 是 `style` 的字段，不是 `<Text>` 的属性，写成属性通不过类型检查。
- 平台差异写在 `ios`、`android`、`macos`、`windows`、`desktop`、`web` 属性里；安全区和键盘用 `env(safe-area-inset-top)`、
  `env(keyboard-inset-height)`。

### 铁律 9：材质只经 `surface-gate.ts`

业务代码不出现 `glass`、`glass-clear`、`glassEffect`、`backdropFilter`、`backdrop-blur-*`。
用 [`src/ui`](../../src/ui/surface-frame.tsx) 的 `<FloatingChrome>`、`<ReadingCanvas>`，或
[`surface-gate.ts`](../../src/theme/surface-gate.ts) 的 `floatingChromeSurface()`、`solidReadingSurface()`。
分流规则见[界面规格](../architecture/ui-and-surfaces.md#材质分流)与 [ADR-003](../decisions/branding/adr-003-platform-surface-gate.md)。

### 铁律 10：组件只从 `@/ui` 导入，主题只经 `theme-bus.ts`

- 视图不直接导入 `shadcn-nsh`、`nsh-shadcn`、`tyray-nsh-ui`；缺什么先在 [`src/ui/index.ts`](../../src/ui/index.ts) 导出。
- `tooltip` 属性只接受元素，传字符串会被忽略；写 `tooltip={tooltipBubble("Close")}`。
- `<Mentions>` 在 `items` 变化时会再次调用 `onSearch`，异步查询要按查询词去重，否则会循环请求。
- 不调用 `setTheme`、`selectTheme`，不调用 `tyray-nsh-ui` 的 `applyTheme()`。唯一入口是
  [`theme-bus.ts`](../../src/theme/theme-bus.ts)，见 [ADR-004](../decisions/ui/adr-004-ui-facade-and-theme-bus.md)。
- `shadcn-nsh` 的 `Spinner` 必须给 `tint`；`Badge` 的 `variant` 只有 `default` 和 `outline`，颜色用 `tone`。
- 不引入任何 Vim 模式：没有 `vimMode`、模态状态机、Vim 键位或设置项。编辑器用 NSH 原生 `Editor`。

### 铁律 11：非正文 UI 守字量预算与呼吸间距

见[下一节](#非正文-ui-字量预算与呼吸间距铁律)。

## 非正文 UI 字量预算与呼吸间距铁律

Chrome Content Budget & Spacing Discipline。原版 Ait 被批评“满屏都是字、很乱”，原因不是对话正文长，
而是正文以外的组件（侧栏、Composer 底栏、状态栏、面板工具栏、状态胶囊、设置项）塞了过多文字且间距过紧。
文字密度只留给对话正文、代码和文件内容。这是架构约束，见 [ADR-006](../decisions/ui/adr-006-chrome-content-budget.md)。

### 字量预算

| 位置                 | 默认可见                                         | 其余去处                                    |
| -------------------- | ------------------------------------------------ | ------------------------------------------- |
| 按钮、Tab、菜单项    | 1–2 个短词；图标能自解释的只用图标               | Tooltip                                     |
| 侧栏工作区行         | 状态点加单行截断标题，至多 1 个极短签            | 悬停卡片、选中行展开、右键菜单              |
| Composer 占位符      | 一个短句，如 `Message Agent…`                    | 不写说明                                    |
| Composer 底栏        | 图标或单个短词；上下文用量是圆环，不写百分比     | 悬停显示数字，次要开关进 Popover            |
| 状态栏               | Host 在线点和短名、当前分支                      | 资源、延迟、用量进 Popover；仅异常时露出    |
| 面板顶栏             | 图标按钮                                         | Tooltip；低频操作进“更多”菜单和命令中心     |
| 折叠的工具 Trace     | 单行：图标、动词、短目标，加淡色耗时             | 命令全文、长路径、JSON 只在展开后出现       |
| 设置、审批卡、空状态 | 自解释的标题                                     | 确需说明时至多一行，不用横幅                |

同一指标在一屏内只出现一次：Composer 已有上下文圆环，状态栏就不再显示它。

风险信息不受预算压缩。审批的命令、目录、绕过安全检查的警告、破坏性操作的确认必须完整可见，不能只放进 Tooltip。
图标按钮必须有 `accessibilityLabel`；触屏没有悬停，藏进 Tooltip 的信息要另有点按入口。

### 间距与层次

- 列表行至少 `py-2`，分组之间 `pt-4 pb-1.5`，图标与文字 `gap-2`，底栏控件之间 `gap-2.5` 到 `gap-3`，区块之间 `gap-4` 到 `gap-6`。
- Composer 输入区 `px-4 py-3`，状态栏 `px-4`、`gap-4`，面板内容 `p-4` 到 `p-5`。
- 同权重的文字不上下紧贴。主标签用 `text-foreground font-medium`，次要信息用 `text-muted-foreground text-xs`；
  `text-foreground` 留给正文和当前焦点。
- 用留白和一级表面色差（`bg-background` 到 `bg-card` 或 `bg-muted`）分区，不用框线套框线：
  不嵌套卡片，不叠双层边框，每处至多一条 `border-border` 细线。
- 不用高饱和彩底徽章表达常态，彩色只留给需要用户处理的状态。

### 正文与动效

- 对话流居中，列宽 760–820pt。工作过程分 Compact / Standard / Detailed / Verbose 四档，默认 Standard：每组一行，思考块收起；出错、待审批、提问的行任何一档都不藏。
- 弹簧只用于有因果的交互，位移 6–8pt，并遵守 `reduceMotion()`。用 `<SpringReveal>` 和 `<SpringPress>`，不自写。

## 测试

- 测试文件是 `*.test.tsx` 或 `*.test.ts`，从 `"nsh/test"` 导入，放在被测代码旁边；`verify` 按目录选取。
- 不等真实时间。`app.wait(ms)` 在系统时钟下就是睡眠，会被 `npm run check:conventions` 拒绝；用 `app.waitFor()`、`app.waitUntil()`
  等待结果。必须推进时间时用手动时钟 `open(entry, { clock: {} })`，并在该行尾写 `// virtual time`。
- 只运行 `nsh test src` 或更具体的路径。不带路径的 `nsh test` 会连 `vendor/ait` 里的测试一起执行。

## 代码模板

应用入口见 [`App.tsx`](../../App.tsx)，多步问答见 [`src/ui/questionnaire.tsx`](../../src/ui/questionnaire.tsx)。
下列模板均通过 `nsh check`。

### 模板 1：信号 Store

```ts
import { batch, computed, signal } from "nsh";

export interface AgentSummary {
  id: string;
  name: string;
  unread: boolean;
}

const agentsSignal = signal<AgentSummary[]>([]);
const activeIdSignal = signal<string | null>(null);

export const agents = () => agentsSignal();
export const activeAgent = computed(
  () => agentsSignal().find((agent) => agent.id === activeIdSignal()) ?? null,
);

export function selectAgent(id: string) {
  batch(() => {
    activeIdSignal.set(id);
    agentsSignal.update((list) =>
      list.map((agent) => (agent.id === id && agent.unread ? { ...agent, unread: false } : agent)),
    );
  });
}
```

### 模板 2：响应式组件

```tsx
import type { ViewProps } from "nsh";
import { linkedSignal, split, Text, View } from "nsh";

import { Button } from "@/ui";

export interface ModePickerProps extends ViewProps {
  modes: readonly { id: string; label: string }[];
  onSelect: (id: string) => void;
}

export function ModePicker(props: ModePickerProps) {
  const [own, rest] = split(props, ["modes", "onSelect", "class"]);
  // 上游列表变化（例如切换 Provider）时重置为第一项。
  const selectedId = linkedSignal(() => own.modes[0]?.id ?? "");

  return (
    <View {...rest} class={`flex-row items-center gap-2 ${own.class ?? ""}`}>
      <If
        when={own.modes.length > 0}
        else={<Text class="text-xs text-muted-foreground">No modes</Text>}
      >
        <Each of={own.modes} key={(mode) => mode.id}>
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

### 模板 3：异步数据

```tsx
import { Loading, resource, Text, token, View } from "nsh";

import type { DiffResult } from "@/contracts";
import { DaemonClientContext } from "@/contracts";
import { Button, Spinner } from "@/ui";

export function ChangeCount(props: { workspaceId: string }) {
  const client = DaemonClientContext();
  const diff = resource(
    () => props.workspaceId || null, // null、undefined、false 时不请求
    async (workspaceId): Promise<DiffResult> => client.getDiff(workspaceId, "uncommitted"),
  );

  return (
    <Loading fallback={<Spinner tint={token("muted-foreground")} />}>
      <If
        when={diff.error()}
        else={<Text class="text-xs text-muted-foreground">{diff()?.files.length ?? 0}</Text>}
      >
        {(error) => (
          <View class="gap-2">
            <Text class="text-sm text-destructive">{String(error())}</Text>
            <Button size="sm" variant="ghost" onPress={() => void diff.refetch()}>
              Retry
            </Button>
          </View>
        )}
      </If>
    </Loading>
  );
}
```

### 模板 4：流式消息与工具 Trace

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
} from "@/ui";

interface ToolStep {
  readonly id: string;
  readonly title: string;
  readonly status: "running" | "done" | "error";
  readonly duration?: string;
  readonly output?: string;
}

// TraceLine 没有 "done"：完成的步骤不给状态。
const traceStatus = (step: ToolStep) => (step.status === "done" ? undefined : step.status);

export function AssistantTurn(props: {
  markdown: string;
  streaming: boolean;
  tools: readonly ToolStep[];
}) {
  return (
    <View class="gap-4 bg-background">
      <TextView markdown={props.markdown} selectable options={{ streaming: props.streaming }} />
      <If when={props.tools.length > 0}>
        <Trace>
          <Each of={props.tools} key={(tool) => tool.id}>
            {(tool) => (
              <TraceCollapsible>
                <TraceCollapsibleTrigger>
                  <TraceLine status={traceStatus(tool())}>
                    <TraceIcon />
                    <TraceTitle>{tool().title}</TraceTitle>
                    <If when={tool().duration}>
                      {(duration) => <TraceDescription>{duration()}</TraceDescription>}
                    </If>
                  </TraceLine>
                </TraceCollapsibleTrigger>
                <TraceCollapsibleContent>{tool().output ?? ""}</TraceCollapsibleContent>
              </TraceCollapsible>
            )}
          </Each>
        </Trace>
      </If>
    </View>
  );
}
```

### 模板 5：`@` 与 `/` 补全输入

```tsx
import { signal } from "nsh";

import { type MentionItem, Mentions } from "@/ui";

export function PromptInput(props: { files: MentionItem[]; commands: MentionItem[] }) {
  const draft = signal("");
  return (
    <Mentions
      value={draft()}
      onChange={({ value }) => draft.set(value)}
      items={{ "@": props.files, "/": props.commands }}
      placement="top"
      placeholder="Message Agent…"
    />
  );
}
```

### 模板 6：悬浮顶栏与阅读画布

```tsx
import type { JSX } from "nsh";
import { Scroll, Text, View } from "nsh";

import { floatingChromeSurface } from "@/theme/surface-gate";
import { FloatingChrome, ReadingCanvas } from "@/ui";

const HEADER_HEIGHT = 48;

export function ReadingPage(props: { title: string; children?: JSX.Element }) {
  // Apple 平台的正文从悬浮顶栏下方穿过；其他平台的顶栏占据自己的一行。
  const floats = () => floatingChromeSurface("header").enablesScrollRefraction;
  return (
    <ReadingCanvas class="relative flex-1 flex-col">
      <FloatingChrome
        chromeRole="header"
        class={`flex-row items-center px-4 ${floats() ? "absolute top-0 right-0 left-0 z-10" : ""}`}
        style={{ height: HEADER_HEIGHT }}
      >
        <Text class="line-clamp-1 text-sm font-medium text-foreground">{props.title}</Text>
      </FloatingChrome>
      <Scroll
        class="flex-1"
        contentStyle={{ paddingTop: (floats() ? HEADER_HEIGHT : 0) + 12, paddingHorizontal: 24 }}
      >
        <View class="w-full max-w-[800px] self-center">{props.children}</View>
      </Scroll>
    </ReadingCanvas>
  );
}
```
