# 文档维护规范

每份文档应有明确用途和归属。当前说明对照源码维护；历史证据保留当时的范围，不能混作操作指南。

## 分类与入口

| 目录            | 内容                                                       |
| --------------- | ---------------------------------------------------------- |
| `architecture/` | 当前组件职责、依赖与数据所有权；按能力的现行规格           |
| `decisions/`    | 按 core、clients、ui、branding 分类的 ADR                  |
| `operations/`   | 当前可执行的配置、诊断、构建与发布流程                     |
| `policy/`       | 工程约束与贡献规范                                         |
| `plans/`        | 尚未实施或未完成验收的工作                                 |
| `reports/`      | 只保留说明；验证证据写在 PR 描述中                         |

根 README 负责产品和快速开始；`docs/README.md` 只提供按任务的导航，不逐条复制 ADR、版本和报告。
完整 ADR 清单归 `decisions/README.md`（脚本生成），未完成事项归 `plans/README.md`。
相同流程选择一份权威操作文档，其余入口链接到它。

上游 Ait 的协议、daemon 行为和既有决策以 `vendor/ait/docs/` 为准，这里只写本仓库新增的约束。
引用上游文件用行内代码写路径（如 `vendor/ait/docs/operations/speech.md`），不写成链接：
CI 的文档检查不取子模块，指向其中的链接会失败。引用上游决策写“上游 ADR-204”，与本仓库编号区分。

## 写什么

- 只写读代码得不到的内容：决策及其理由、跨组件的约束、从源码难以发现的陷阱。动笔前先问维护者不读这段会做错什么；
  读相关代码就能回答的不写。只关乎一处代码的原因写成旁边的简短注释；链接源码，不复制源码。
- 不列举功能、字段或方法，不复述控制流，不维护文件清单，不在文档里追加 PR 摘要；
  类型、测试和代码记录实现，用户可见变更进 [CHANGELOG](../../CHANGELOG.md)，验证证据进 PR 描述。
- 规格写已生效的约束。尚未实现的部分写明“未实现”并登记到[未完成工作](../plans/README.md)，不写成已有能力。
- 决策或约束改变时，改写或删除规格与操作文档中受影响的正文，不在后面追加一段新行为说明。新页面需要有独立、持久的存在理由。
- 已接受 ADR 的决策正文不原地改写，变化记在抬头：由后续 ADR 引起的，在新 ADR 的 front matter 登记关系，
  旧 ADR 抬头加“后续修订”行链接它；未达门槛的代码变化使旧 ADR 过期的，加带日期的“修订说明”行写明现状并链接规格或源码。
- 调研笔记、施工图纸、分工表和 Agent 草稿不提交，放在工作树之外。

## 更新与归档

1. 达到[门槛](#adr-门槛)的修改增加 ADR，并更新架构概览和对应的现行规格：
   规格写结论，ADR 只保留决策过程。单纯文档整理无需新增架构决策。
2. 新 ADR 以引入它的 PR 的编号为编号：先开草稿 PR，再命名文件（950 号 PR 新增 `adr-950-<slug>.md`，不足三位补零）。
   编号由 GitHub 分配，并行的 PR 不会选中同一个号；编号因此不连续，一个 PR 至多新增一篇 ADR。
   ADR-001 至 ADR-006 是建仓时的基线决策，早于第一个 PR；编号为 1 至 6 的 PR 若需要新 ADR，关闭后重开以取得新编号。
   ADR 包含 [front matter](#adr-元数据)、标题、背景、决策和后果；
   修订或取代旧决策时在 front matter 中登记关系，正文说明影响的条目。
3. 操作命令对照当前脚本和工作流；平台、权限、生命周期和默认值对照源码。
   数量、版本和动态能力优先引用查询入口或权威清单，避免复制易过期数字。
4. 计划完成或被取代后，把仍未完成的工作留在当前计划，结论并入规格，再删除原计划；历史版本由 Git 保存。
5. ADR 不按年龄机械归档：仍有效的边界保留原路径，被取代的决策标明后继。
6. 单次 PR 的验证证据（源码提交、平台、命令、范围、限制，测试结果与覆盖率分开）写在 PR 描述中，
   不新增 `reports/` 文件；仍需长期引用的测量结论并入规格或操作文档。
   Rust 验证遵循[仓库约定](../../AGENTS.md)与 [Rust 规范](rust.md)。

## ADR 门槛

ADR 只记录持久边界的变化：crate 或模块的归属与依赖方向、跨组件契约（协议、端口、存储格式）、
安全或权限边界，以及需要多处代码共同遵守的规则。功能设计、单个组件的行为细节、
参数调优和缺陷修复写进对应的现行规格或操作文档，并在 PR 描述中说明。

- 需要 ADR：“非 Apple 平台不使用任何玻璃或模糊材质”
  （[ADR-003](../decisions/branding/adr-003-platform-surface-gate.md)）约束了全部视图和主题。
- 不需要 ADR：调整某个面板的默认宽度或某段弹簧参数，写入代码或[界面规格](../architecture/ui-and-surfaces.md)即可。

## ADR 元数据

每个 `decisions/<分类>/adr-<编号>-<slug>.md` 以 front matter 开头：

```yaml
---
id: ADR-950
status: accepted
date: 2027-01-15
supersedes: []
amends:
  - clients/adr-005-loopback-browser-session.md
paths:
  - ext/ait-browser-bridge
  - src/panels/browser
---
```

- `id` 与文件编号一致；`date` 为决策日期（`YYYY-MM-DD`）。
- `status` 取 `proposed`（未接受）、`accepted`（生效，包括已实现）、`superseded`（整体被取代）或
  `withdrawn`（撤销且无后继）。附带说明写在正文的“状态说明”行，不放进枚举。
- `supersedes` 列出被本决策整体取代的 ADR，对方状态必须为 `superseded`；`amends` 列出被本决策部分修订、
  部分取代或扩展的 ADR，对方仍生效。两者写相对 `decisions/` 的路径，可省略空列表。
- `paths` 列出受决策约束的仓库路径，必须存在，`adr.mjs governs` 按前缀反查。

`decisions/README.md` 由 `node scripts/adr.mjs index` 生成，只手工维护首个二级标题之前的说明。
生成部分不随 PR 提交：每个新 ADR 都会改动同一处，并行的 PR 必然冲突，因此合并到 `ait-nsh` 后由
[ADR 工作流](../../.github/workflows/adr.yml)重新生成并提交，在此之前索引可能落后于目录。
`npm run check:docs` 拒绝缺少字段、未知状态、不存在的关系目标或路径、取代关系与状态不一致，以及重复编号。
同一工作流对 PR 运行 `node scripts/adr.mjs pull-request --number <PR 编号>`，拒绝编号不是 PR 编号的新 ADR
和对索引生成部分的改动；本地可用同一命令自查，默认与 `origin/ait-nsh` 比较。

## 文档变更检查

创建或更新 PR 时，对照完整差异，分别判断是否需要更新现行文档、ADR 和 CHANGELOG。
相关更新随同一 PR 提交，按 [PR 模板](../../.github/pull_request_template.md) 逐项附上链接或说明无需更新的原因。
落实已有决策时引用对应 ADR。

用户可见的新功能、行为变化和修复写入 [CHANGELOG](../../CHANGELOG.md) 的 `## Unreleased` 一节，
说明用户会看到什么变化、需要采取哪些操作。若该节不存在，在最新版本之前新建。

移动文档时修正入站链接、文档自身的相对路径和相关附件引用。
运行 `npm run check:docs` 检查本地链接与 ADR 元数据，并对改动文件运行 `git diff --check`。
`npm run check:docs` 还拒绝 `docs/README.md` 链接单篇 ADR（改链规格、操作文档或 `decisions/README.md`）
以及 `docs/reports/` 中 README 以外的文件。
从 `docs/README.md` 出发，通过 Markdown 行内链接应能到达 `architecture/`、`operations/`、`plans/` 和 `policy/` 下的每一页。
检查还覆盖这些页面之间指向常规井号标题的锚点，以及行首或行内代码开头的 `npm run` 根脚本名。
不执行示例命令，不访问外部网站。自定义 HTML 锚点、复杂标题和范围外页面的引用仍需人工核对。
仅修改文档且未改动 `ext/` 的 Rust 代码时，不运行 Rust 测试。
