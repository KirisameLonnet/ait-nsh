# 通知卡片与通知中心接口

应用内通知统一由 [`src/notifications/`](../../src/notifications/index.ts) 提供，负责右上角悬浮卡片（基于 `shadcn-nsh` 的 `Toaster`）与右侧/整页通知中心面板（`kind: "notifications"`），系统级 OS 通知仍由 [`src/desktop/notifications.ts`](../../src/desktop/notifications.ts) 保持既有行为。

## 核心接口

```ts
import { dismiss, notify, registerNotificationSource, update } from "@/notifications";

const id = notify({
  id: "git-error:ws-1:Push",     // 可选；同 id 合并更新，不堆叠重复卡片
  source: "git",                 // 已注册的来源 id
  level: "error",                // info | success | warning | error | attention
  title: "Push failed",          // 卡片单行标题
  body: "Non-fast-forward.",     // 卡片至多两行摘要（自动脱敏截断）
  scope: { serverId, workspaceId, workspaceName, agentId, terminalId },
  actions: [{ label: "Retry", onPress: () => {} }], // 卡片至多展示一个动作
  progress: 0.4,                 // 可选 0–1 进度；未传且会自动消失时显示倒计时进度条
  sticky: true,                  // error / attention 默认常驻，直到处理或关闭
});

update(id, { progress: 1, level: "success", sticky: false });
dismiss(id); // 关闭悬浮卡片；历史记录保留在通知中心
```

## 注册新来源

新增通知来源只需在一处调用 `registerNotificationSource`（内置来源定义见 [`src/notifications/sources.ts`](../../src/notifications/sources.ts)）：

```ts
registerNotificationSource({
  id: "my-source",
  label: "My Source",
  icon: InfoIcon,
  defaultLevel: "info",
  onOpen: (record, nav) => {
    nav.openSettings("general", record.scope?.serverId);
  },
});
```

## 展示与持久化约束

- **卡片**：桌面右上角（避开标题栏按钮）、手机顶部居中并可上滑收起；最多同时 3 张，其余进中心。信息/成功 5s、警告 8s，底部细进度条倒计时，鼠标悬停暂停；错误与需要批准（`attention`）常驻直到处理。
- **静默条件**：窗口在前台且焦点在内、并且通知指向的会话或终端面板当前可见时，不弹悬浮卡片，只进入通知中心。
- **面板**：以普通面板种类 `notifications` 注册进 `PanelRegistry`（`allowedZones: ["right", "center"]`），桌面经状态栏铃铛在右侧打开，手机整页打开。
- **持久化**：按设备在 `Storage`（`ait.notifications.history.v1`）保存最近 200 条；按主机移除或账号切换/登出清理；写入前剥离令牌与敏感字段并截断摘要，不保存消息全文。
