# OMP 复用审计与渐进工具正文压缩设计草案

日期：2026-12-22
状态：维护者已确认“可恢复的有损工具正文结构压缩”路线；批准先落实 F0 许可/公开能力审计与 F1 离线覆盖验证。运行时实现、模型调用、发布及部署不在本次批准范围。现有 alpha.2、严格 R1、A 类验收与原 H5 结论不变。

## 目标与纠偏

目标是自动、可恢复且在真实长任务中具有可测收益的上下文管理。当前严格 R1 不具备已证明的自然覆盖，不能仅补 auto 开关便声称达成目标。后续策略允许明确披露的有损工具正文压缩；恢复能力不等于首次回答质量保证。

## 已核验参考与许可证

固定 commit：`95573017c5dbbce23a03b38b9db43bed0d8a1d3b`，不是本地工作树 HEAD。

- LICENSE：https://github.com/can1357/oh-my-pi/blob/95573017c5dbbce23a03b38b9db43bed0d8a1d3b/LICENSE
- 算法：https://github.com/can1357/oh-my-pi/blob/95573017c5dbbce23a03b38b9db43bed0d8a1d3b/packages/agent/src/compaction/shake.ts
- 文本：https://github.com/can1357/oh-my-pi/blob/95573017c5dbbce23a03b38b9db43bed0d8a1d3b/packages/utils/src/shake-text.ts
- 保护：https://github.com/can1357/oh-my-pi/blob/95573017c5dbbce23a03b38b9db43bed0d8a1d3b/packages/agent/src/compaction/tool-protection.ts
- 测试：https://github.com/can1357/oh-my-pi/blob/95573017c5dbbce23a03b38b9db43bed0d8a1d3b/packages/agent/test/shake.test.ts

根许可证为 MIT，版权包含 Mario Zechner、Can Bölük、Stencil Labs, Inc.；复制或实质改编必须随源码及分发包保留完整版权和许可。已读取的相关源无独立许可头；尚未完成依赖闭包的全部许可/NOTICE 审计，因此不是最终分发法律结论。实施前固定 vendored 文件及依赖清单，再核对逐文件许可，不添加整个 OMP 运行时依赖。

## 源码事实与复用清单

| 模块/能力 | 已核验行为 | 决策 |
|---|---|---|
| `compactShakeText` | 默认20保留行、头6尾4、单行240字符；结构信号超预算时均匀抽样；短行数长文本也可能截短 | 最优先适配复用纯算法，必须标有损；禁止声称保留全部错误/警告 |
| `shakeBlockRanges` | 识别完整 fenced/XML 外层块 | 可复用检测及测试，首版只用于工具正文内部，不扩展到用户/助手/custom |
| placeholder/footer | 使用 spill-url/region 引用 | 不直接搬引用协议；替换为本项目 journal 授权恢复标识 |
| tool protection | skill及恢复读保护；调用ID索引后项覆盖前项 | 复用保护意图，不复用后项覆盖的配对行为；本项目重复ID仍拒绝 |
| superseded reads | 按相同读取路径或后续成功修改判淘汰，不比较正文/历史版本 | 不是精确去重，不自动纳入首版；需独立批准历史证据淘汰语义 |
| deterministic scoring | recency/type/dead-weight评分，不是语义正确性证明 | 仅用于已通过资格门禁的候选排序，不允许分数突破保护 |
| progressive planner | compact→elide→exchange collapse→深度prose及保护尾部放宽 | 借鉴预算和净收益核算；首轮只compact，不自动升级elide/collapse |
| mutation/cache invalidation | 修改OMP entry及消息缓存 | 不复用；沿用Pi公开context_edit与实际提交核验 |
| thinking/prose/call collapse | 可能移除thinking、用户/助手旧文本或清空调用参数 | 当前修订不实施，不能移植为工具正文策略的一部分 |
| 测试 | 固定测试覆盖superseded、结构压缩、prose、collapse | 选择适用fixture并保留许可；通过不代表Pi wire/质量已验收 |

`shake-text.ts` 运行依赖 spill-url；核心文本选择可在保持来源标记的情况下提取，恢复标记使用注入footer。`shake.ts` 依赖OMP消息/entry类型、Tokenizer、patchInputPaths、message-cache和工具保护，不能整文件直接当作Pi扩展核心。

## 三条路线

1. 推荐：工具正文结构压缩。无需重复副本，先扩大理论覆盖；明确有损且可授权恢复。
2. 扩大superseded淘汰。贴近OMP，但旧版本源码/失败排查证据可能丢失；首轮不选。
3. 完整多阶段OMP移植。范围涉及助手/用户、调用参数及保护放宽，与当前契约冲突最大；暂不选。

## 已批准的首轮研究契约

- 严格R1继续独立保留；新增 `structured-tool-compact-v1`，默认关闭，仅离线preview研究。
- 仅处理实时可信身份、完整唯一配对的单纯文本工具结果；工具白名单及wire保留字段逐项H0验证，未知metadata不剥离。
- 近期16K与最近两完整执行轮次仍保护；skill/AGENTS/spec/plan/review、用户/助手/custom、恢复结果、图片/混合结果及他人edit不处理。
- 首轮诊断/测试失败、diff、配置与机器格式整项保护；普通源码是否可压缩列入单独质量分层，不宣称无损。工具成功不足以判格式安全。
- 同一旧结果不需要Anchor或跨epoch等价证明，因为本策略明确不是去重；但其原文、scope、ownership、hash和恢复授权必须独立核验。不同策略的证明不可混用。
- 不按固定关键词宣称日志无诊断；分类不确定默认跳过。白名单过窄导致零覆盖时如实失败，不在实现中偷偷扩大。
- replacement明确标记有损、保留/省略范围及授权恢复入口；用实际wire含footer后重算净收益。
- 不保留本地额外全文库，不直接写Session；新增journal schema/策略的兼容恢复需独立设计并回归partial/restart/branch/compaction。
- 无安全boundary时仍预约等待；不额外唤起模型，不接管overflow，不依靠私有API。

## 分阶段可行性门禁

F0：先完成许可证闭包与Pi公开能力检查。确认工具正文替换、metadata/wire、原文恢复、压缩后重启均可行；不能从旧A验收继承新策略通过。

F1：本地有界只读发现。分母按文本类型、保护与工具身份分别报告。旧历史只能报告潜在机会，不认领生产资格。至少两个独立任务类型存在非零净收益线索才继续；否则停止并说明保护/分类是否令新路线仍无覆盖。此门槛是投资筛选，不是统计普遍性结论。

F2：前瞻小试点。独立审阅任务，不指示模型重复read或填充上下文；使用公开事件建立身份，先preview。预注册必需事实、设计约束、历史失败和恢复问题，隐藏参考答案。

F3：质量配对。在同一冻结快照仅改变replacement，固定model/params/output上限，独立预算、顺序及缓存字段。记录基线自身失败，不能因基线失败便接受处理组；事实遗漏不得以“可恢复”直接豁免。所有失败保留，不反复改题转绿。

F4：仅F0–F3通过后另批manual、自动调度及生产验收计划。先完成手动再auto；auto仍需收益、缓存/费用、长期资源及回滚证据。发布、部署和远程调用均需另行授权。

## 本轮非交付

本设计不是已完成OMP全量审计、不是对有损策略的生产批准。实施计划见 `../plans/2026-12-22-structured-tool-feasibility.md`。尚需核对完整调用侧的artifact/persistence流程与依赖许可闭包；尚无新策略覆盖与质量数据。只保留现有alpha默认observe，auto/R2/endpoint均不改变。
