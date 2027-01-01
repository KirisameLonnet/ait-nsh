---
id: ADR-004
status: accepted
date: 2026-12-31
paths:
  - src
  - nsh.json
---

# ADR-004：组件库经 `src/ui` 统一导出，主题由单一总线原子切换

## 背景

没有一个 NSH 组件库覆盖全部需要：`shadcn-nsh` 提供主体控件，`nsh-shadcn` 提供多步问答，
`tyray-nsh-ui` 提供多标签终端和补全输入。它们有同名组件，其中两个还各带主题运行时。
视图若各自挑选来源并各自切换主题，会混用外观，切换时先后闪烁，升级某个库也要逐处修改。

## 决策

1. `src/ui` 是视图使用组件库的唯一入口。`shadcn-nsh` 是默认来源并整体导出；另外两个库只逐项导出它缺少的组件。
2. `src/theme/theme-bus.ts` 是唯一写入主题的模块。它把主题 JSON 编译为 `shadcn-nsh` 主题，由 `selectTheme()` 一次提交，
   同时更新 NSH 核心 Token，三个库随之在同一帧切换。`tyray-nsh-ui` 的 `applyTheme()` 不导出也不调用。
3. 主题格式是标准 shadcn JSON（`cssVars.light` 与 `cssVars.dark`，可选 `cssVars.theme` 和代码高亮 `syntax`），
   因此 tweakcn 等工具的导出可以直接导入。不发明私有格式。
4. 导入的主题先编译并应用成功再保存；失败时保留当前主题和已存数据。主题只能改颜色、圆角和字体，
   不能改变 [ADR-003](../branding/adr-003-platform-surface-gate.md) 的材质分流。
5. 启动时在首帧前同步应用默认主题，再异步恢复用户的选择。

## 后果

- 视图只使用语义 Token，写死的颜色不会随主题变化，因此属于缺陷。
- 更换或升级组件库时，影响集中在 `src/ui` 和主题总线。
- 保存过非默认主题的用户在启动时可能先看到默认主题，直到存储读取完成。
