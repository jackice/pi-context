# Structured Tool Compression Feasibility Implementation Plan

> **For OMP 原生执行层:** REQUIRED CONSUMER: OMP 原生执行层。按 checkbox 逐项执行；只实施 F0/F1，不改生产策略。

**Goal:** 在移植运行时前确认纯文本选择算法的许可闭包和潜在自然覆盖。

**Architecture:** 提取固定 OMP 版本的纯文本选择逻辑供离线分析，恢复 footer 由调用方注入。工具资格、保护和收益单独计算；历史统计不产生 provenance 或 journal ownership。

**Tech Stack:** TypeScript、Bun、公开 Pi 类型、本地只读 JSONL、SHA-256。

## Global Constraints

- 依据：`../specs/2026-12-22-omp-reuse-audit-design.md`，维护者已确认路线。
- 只修改 pi-context，不修改已部署 alpha、其他扩展或宿主。
- 不调用模型、不发送私人历史；不直接写 Session，不执行历史工具。
- 严格 R1、16K/两轮保护、400-token 最小区域及授权恢复不变；auto/R2/endpoint 均不启用。
- 旧历史仅用于潜在覆盖；缺失身份必须报告 unknown，不能追认资格。

## 文件结构规划

- `docs/evidence/structured-tool-f0.md` — 固定来源、许可与能力差距记录。
- `probes/lib/structured-tool-text.ts` — 后续仅离线使用的 MIT 改编纯函数；不由 src/index.ts 导入。
- `THIRD_PARTY_NOTICES` — 复制算法时加入完整上游版权及 MIT 许可，届时同步 npm files。
- `tests/eval/structured-tool-text.test.ts` — Unicode、CRLF、预算和可观测有损行为。
- `probes/h5-structured-coverage.mjs` — 有界只读发现及匿名漏斗。
- `tests/eval/structured-coverage.test.ts` — 类型、保护、配对和净收益反例。
- `docs/evidence/h5-structured-coverage.md` — 分母、拒绝原因、来源集合身份及停止结论。

## Task 1: F0 许可与公开能力关口（主会话）

- [x] 读取固定 commit 的完整 shake-text.ts、根及 utils 包 LICENSE；记录 hash。
- [x] 固定提取边界：只取 CompactShakeTextOptions、常量、clampLine、compactShakeText；不取 spill-url、placeholder、匹配器、OMP 运行时。
- [x] 在复制前加入完整许可文本和来源说明，核验分发包包含 NOTICE。
- [ ] 制定新策略 journal schema、恢复路由及旧版本拒绝处理，不先改现有 R1 schema。
- [ ] 使用隔离真实宿主验证新策略 replacement 的 metadata/wire、部分提交、重启及授权恢复。现有 A 仅证明公共机制路径，不作为新策略通过。

**Acceptance:** 每个提取符号可追溯；无新增 OMP 包依赖。新策略写入保持禁止，直到独立真实契约通过。

## Task 2: F1 纯算法与类型漏斗（主会话）

- [x] 先写消费者测试：多行、短文本、超长单行、CJK/emoji、不成对 surrogate、CRLF、footer 抵消费用、输入不变及确定性。
- [x] Run `bun test tests/eval/structured-tool-text.test.ts`，记录行为级 RED；再加入 MIT 改编实现。
- [x] 明确算法会抽样信号并截短单行，省略范围和字符截断分别计量；Unicode 不能切断码点。
- [ ] 测试未知格式、失败结果、diagnostic/test/diff/config/机器格式、混合图片、custom/恢复结果全部排除。普通源码单列质量层，不默认并入可用资格。
- [ ] 实现工具配对、近期完整交换并集、有界尾部与实际 footer 后净收益检查；不读取当前磁盘文件判断历史类型。
- [ ] Run `bun test tests/eval/structured-tool-text.test.ts tests/eval/structured-coverage.test.ts` 和 `bun run typecheck`。

## Task 3: F1 历史发现与独立复核

- [ ] 只使用既有授权且 hash 未变化的源集合；输出目录0700/文件0600。拒绝变化源，原文不进仓库或 stdout。
- [ ] 分别报告：单文本总量、身份unknown、类型unknown、受保护量、算法可缩减量、最终正净收益量；潜在线索不称为生产候选。
- [ ] 每个任务类型须有独立人工来源核验，不能仅关键词分类；匿名汇总不可反推私人路径。
- [ ] 主会话冻结证据后整理 review-handoff，reviewer 只读复核算法、隐私、配对及漏斗口径。无独立可并行实现块，不预先 fan-out；需要时 task 仅分配不重叠文件，跨任务依赖通过消息交接。
- [ ] 至少两个独立类型有非零潜在净收益才建议继续 F2，否则停止；不得放宽保护来跨越此门槛。

**Verification:** 定向测试、typecheck、源前后 hash、权限、匿名输出 schema、统计与文档一致性。

## 后续非授权阶段

F2 真实前瞻 preview、F3 事实保真配对需新的冻结任务与明确模型预算。F4 manual/auto、发布/部署另批。不得把 F1 的理论可缩减率当作任务成功率或计费收益。
