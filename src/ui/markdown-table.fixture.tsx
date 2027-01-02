// Fixture for verifying Markdown table styling, wide-table horizontal scrolling, body font scaling,
// and frontmatter preview across standard (900-960px) and narrow (600px) viewports.

import { colorScheme, mount, Scroll, signal, Storage, Text, View } from "nsh";

import { AitStoreContext, createMockAitStore } from "@/contracts";
import { MarkdownPreview } from "@/panels/editor";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button, ReadingCanvas, TextView } from "@/ui";

initThemeBus(BUILTIN_THEME_PRESETS);

export const CHINESE_TABLE_MARKDOWN = `**当前批次的 10 项界面整理已同步推进：**

| 在做 | 对应说明 | 进度 |
| :--- | :--- | ---: |
| 组件大小增加「自动」档，按屏幕像素密度换算；高分屏会适度放大到约 1.1 倍，Mac 保持不变 | 解决默认字体偏小与高分屏缩放 | 100% |
| 内置工具的展开详情与侧栏悬停卡统一改为无描边圆角表面 | 工具展示更克制自然 | 100% |
| 跨消息选中并复制，兼容正文段落与表格单元格 | 修复复制无法跨段 | 95% |
| 模型预设与常用参数快速切换 | 补齐模型预设管理 | 90% |
| 消息进入、折叠展开与呼吸圆点过渡动画 | 统一消息流节奏 | 85% |
| 标签增删、设置页切换与侧栏分组展开动画 | 补齐界面过渡 | 80% |
| 日程、历史、导入与任务板页面整理 | 统一信息层级与留白 | 75% |
| 特殊符号、同仓库项目合并与项目图标整理 | 清理历史遗留细节 | 70% |
| 逐项修复合并审查列出的 14 个边界问题 | 落实代码审查意见 | 65% |
| 桌面端整窗共享材质底色与实底圆角内容面板 | 统一桌面视觉语言 | 60% |

**接下来：** 先完成深浅色与窄窗口走查并验收，其余任务按模块陆续合入。`;

export const WIDE_TABLE_MARKDOWN = `下面是一张 8 列宽表格，用来验证在常规列宽与 600 窄窗口下的内部横向滚动与数字列对齐：

| 服务模块 | 运行环境 | 节点标识 | 并发上限 | 平均耗时 | P95 耗时 | 成功率 | 备注说明 |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | :--- |
| 会话调度 | 华东主区 | node-east-01 | 256 | 12.4 ms | 28.6 ms | 99.98% | 常规流量平稳，自动弹性扩缩 |
| 文件索引 | 华东主区 | node-east-02 | 128 | 18.2 ms | 41.0 ms | 99.95% | 增量扫描开启，缓存命中良好 |
| 差异计算 | 华北备区 | node-north-01 | 64 | 24.7 ms | 53.2 ms | 99.91% | 大仓库补丁按分块流式输出 |
| 终端转发 | 华北备区 | node-north-02 | 512 | 4.8 ms | 11.5 ms | 99.99% | 长连接保活正常，无丢包记录 |
| 预览渲染 | 华南边缘 | node-south-01 | 96 | 15.1 ms | 34.8 ms | 99.94% | 静态资源本地缓存与增量刷新 |
| 任务编排 | 华南边缘 | node-south-02 | 192 | 9.6 ms | 22.3 ms | 99.97% | 定时任务错峰触发，队列无积压 |`;

export const PREVIEW_FRONTMATTER_MARKDOWN = `---
title: 设计走查清单
status: 进行中
owner: 界面基础组
tags: [表格, 排版, 深浅色]
---

# Markdown 表格预览

| 检查项 | 目标表现 | 状态 |
| :--- | :--- | ---: |
| 外框与竖线 | 彻底移除直角边框与网格线 | 通过 |
| 表头层级 | 次要文字色、中等字重、比正文小一档 | 通过 |
| 首列对齐 | 与正文左缘对齐，不额外缩进 | 通过 |
`;

type FixtureMode = "chat" | "wide" | "preview" | "narrow";

const store = createMockAitStore();
const modeSig = signal<FixtureMode>("chat");
const cleanSig = signal(false);

void Promise.all([
  Storage.getItem("tableShots.scene"),
  Storage.getItem("tableShots.clean"),
]).then(([scene, clean]) => {
  if (scene === "chat" || scene === "wide" || scene === "preview" || scene === "narrow") {
    modeSig.set(scene);
  }
  if (clean === "1") {
    cleanSig.set(true);
  }
});

function MarkdownTableFixture() {
  return (
    <AitStoreContext.Provider value={store}>
      <ReadingCanvas class="flex-1 bg-background">
        <If when={!cleanSig()}>
          <View class="flex-row items-center gap-2 px-6 pt-3 pb-1">
            <Button size="sm" variant="secondary" onPress={() => modeSig.set("chat")}>
              Mode Chat
            </Button>
            <Button size="sm" variant="secondary" onPress={() => modeSig.set("wide")}>
              Mode Wide
            </Button>
            <Button size="sm" variant="secondary" onPress={() => modeSig.set("preview")}>
              Mode Preview
            </Button>
            <Button size="sm" variant="secondary" onPress={() => store.updateSettings({ bodyFontSize: 18 })}>
              Body 18pt
            </Button>
            <Button size="sm" variant="secondary" onPress={() => store.updateSettings({ bodyFontSize: 14 })}>
              Body 14pt
            </Button>
            <Text testID="fixture-meta" class="text-xs text-muted-foreground">
              {`${modeSig()} · ${colorScheme()} · ${store.settings().bodyFontSize}pt`}
            </Text>
          </View>
        </If>

        <If when={modeSig() === "chat"}>
          <Scroll class="min-h-0 flex-1" contentClass="px-8 py-6">
            <View testID="chat-column" class="w-full max-w-[760px] self-center">
              <TextView
                testID="chat-table-view"
                markdown={CHINESE_TABLE_MARKDOWN}
                selectable
              />
            </View>
          </Scroll>
        </If>

        <If when={modeSig() === "wide"}>
          <Scroll class="min-h-0 flex-1" contentClass="px-8 py-6">
            <View testID="wide-column" class="w-full max-w-[760px] self-center">
              <TextView
                testID="wide-table-view"
                markdown={WIDE_TABLE_MARKDOWN}
                selectable
              />
            </View>
          </Scroll>
        </If>

        <If when={modeSig() === "narrow"}>
          <Scroll class="min-h-0 flex-1" contentClass="px-5 py-5">
            <View testID="narrow-column" class="w-full gap-6">
              <TextView
                testID="narrow-wide-view"
                markdown={WIDE_TABLE_MARKDOWN}
                selectable
              />
              <TextView
                testID="narrow-chat-view"
                markdown={CHINESE_TABLE_MARKDOWN}
                selectable
              />
            </View>
          </Scroll>
        </If>

        <If when={modeSig() === "preview"}>
          <MarkdownPreview markdown={PREVIEW_FRONTMATTER_MARKDOWN} />
        </If>
      </ReadingCanvas>
    </AitStoreContext.Provider>
  );
}

mount(() => <MarkdownTableFixture />);
