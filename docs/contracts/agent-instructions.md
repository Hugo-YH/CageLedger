# 代理指令维护

本契约用于维护 `AGENTS.md`、项目技能及任务指令。普通代码修改按根说明定位相关契约即可。

## 文件职责

- `AGENTS.md` 是全仓入口，保留必须随任务加载的业务语义、数据与发布边界、已授权常规动作和任务索引。细节引用 [契约索引](README.md) 与 [文档入口](../README.md)。OpenAI 的实践也将根说明用作简明索引，详细知识按需读取。[Harness engineering](https://openai.com/index/harness-engineering/)
- `docs/contracts/` 维护分领域规则，验证矩阵统一在 [测试策略](testing-strategy.md)。[CONTRIBUTING](../../CONTRIBUTING.md) 提供开发入口，[文档系统契约](documentation-system.md) 说明公开文档、生成内容和历史资料的维护边界。
- [`.codex/config.toml`](../../.codex/config.toml) 维护项目模型、代理开关与并发上限。分工、委派与升级规则见 [`AGENTS.md`](../../AGENTS.md)。

## AGENTS.md 的发现与验证

Codex 在启动时建立指令链。全局从 `CODEX_HOME` 读取，默认 `~/.codex`，优先使用首个非空的 `AGENTS.override.md` 或 `AGENTS.md`。项目范围从仓库根目录走到启动工作目录，逐目录选取一个非空文件，顺序为 `AGENTS.override.md`、`AGENTS.md`、已配置的备用文件名。更接近启动工作目录的指令优先。项目说明默认受 `project_doc_max_bytes` 的 32 KiB 上限约束。[OpenAI AGENTS.md 指南](https://learn.chatgpt.com/docs/agent-configuration/agents-md#how-codex-discovers-guidance)

仓库现用根 `AGENTS.md`。从根目录启动时，编辑子目录文件不能作为已自动加载该目录说明的证据。专门规则由根索引指向详细契约，只有边界确实独立时才考虑在子目录加说明。排查加载问题时，在相应工作目录开始新会话，核对实际指令来源、启动目录和是否存在覆盖；静态文件存在只能证明结构，不能证明会话已加载或遵循。

## 技能的触发与维护

项目技能在 `.agents/skills/<技能名>/SKILL.md`。Codex 检查启动目录及其到仓库根目录路径上的 `.agents/skills`。发现时先加载技能名称、描述和路径，选用后读取完整 `SKILL.md`，再按需查 `references/`、脚本或素材。`$技能名` 可显式调用，描述提供隐式触发依据。可选的 `agents/openai.yaml` 维护展示、工具依赖和调用策略。`allow_implicit_invocation: false` 仅限制隐式调用。已有技能保留各自调用意图。[OpenAI 技能指南](https://learn.chatgpt.com/docs/build-skills)

用一句清楚的描述说明技能何时适用。一项技能处理一个可重复的工作；较长的参考材料按主题拆分。已有代码和类型足以解答时，可直接使用。Ant API 不确定时使用 `antd`，实际页面一致性、样式归属或焦点审查用 `antd-ui-audit`，巡检目录草稿、发布及参考图用 `inspection-catalog-editor`。设计、选库和动效技能按具体需求触发。跨模块规划可在会话实际提供 `spec-driven-develop` 时按需使用。原 `.codex-run/skills/` 下的标准化入口仅供历史追溯。[OpenAI 技能与提示实践](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra)

## 模型配置与验证

项目默认使用 GPT-6.3 Astra。升级时一起核对 `model`（主代理）、`agents.default_subagent_model`（子代理）和 `review_model`（`/review`）。推理强度和上下文窗口沿用客户端设置。业务系统内的 AI 助手独立配置。

在受信任的项目目录启动新会话，使用 `codex --strict-config app-server --print-startup-config` 检查配置格式，再通过 App Server 的 `config/read` 指定仓库目录并开启 `includeLayers`，核对三个生效值与项目层来源。未受信任时项目层可能被跳过，显式启动参数或角色配置也可能覆盖默认值。格式通过不能证明账号可调用该模型，排查时分别核对客户端可用模型和实际调用记录。[Codex 配置定义](https://learn.chatgpt.com/docs/config-schema.json)

## 委派与 Goals

同一会话最多并行一名子代理。V1 通过 `agents.max_depth = 1` 限制委派深度，V2 忽略该字段，仍按根说明禁止子代理继续委派。[OpenAI 子代理指南](https://learn.chatgpt.com/zh-Hans/docs/agent-configuration/subagents)

- 只读调查可与主代理的独立工作并行。返回入口、文件位置、复现条件和未确认的假设。
- 实现任务说明可写文件、受影响行为和验证目标，主代理避免同时修改这些文件。子代理只做分工范围内的定向检查，交回实际命令、结果和未覆盖项。共享契约或受管环境由主代理协调，避免各自启动完整验证。
- 主代理合并核对实际差异和证据，补齐跨模块验证并完成交付。涉及发布时由主代理统一核对正式版基线和选测计划。扩大并发前用真实任务比较完成质量、总耗时、返工和用量。

Goals 将可持续推进的结果保存在当前会话。对性能优化、复现不稳定测试或需要多轮证据的审查，用户可设定目标、验收证据、允许范围和阻塞时应交付的结果。局部编辑和一次性问题用普通请求。延续目标沿用已有数据与发布授权，完成前核对实际 diff、测试、日志或产物。例如整理代理说明时，用可读的入口、有效链接、受影响文档检查和实际 diff 作为证据，并保留分支、数据和发布边界。[OpenAI Codex Goals 指南](https://developers.openai.com/cookbook/examples/codex/using_goals_in_codex#how-to-write-a-goal)

## 维护与验收

新增规则前确认它针对已知问题、适用于哪些任务，且代码或已有契约尚无覆盖。按影响范围查资料和验证；小修自主完成，只有实际需要交接时才写计划或进度。本轮造成的问题应随实现修复。审查只读，结论依据实际入口和证据。兼容 API 及历史组件单独标明适用范围。

根说明、专项指令和技能统一引用[测试策略](testing-strategy.md)。日常任务按本次改动选择目标，[云端发布](testing-strategy.md#云端发布按改动验收)按正式版以来的累计改动选择目标。不要把备选命令写成每次提交必跑的清单。扩大验证范围时说明影响到的调用链或选测计划列出的原因，区分实测、复用和未覆盖项。

文档纯文字改动检查改动文件的格式、链接和 diff。调整说明或技能时，可用匹配任务和相似但不适用的任务核对触发边界。除非任务需要，避免附加评分、遥测、全仓审计、统一步骤或重复审批。已有指令出现偏差时修正触发或边界。

以下场景用于判断影响范围。[历次整理记录](../archives/agent-instructions/2026-09-12-astra-audit.md)供历史追溯。

| 请求                 | 预期行为                                                                          |
| -------------------- | --------------------------------------------------------------------------------- |
| 修正 Wiki 错字       | 检查目标文档的格式、链接与 diff                                                   |
| 修复局部控件高度     | 定位唯一样式来源，核对相关页面和控件尺寸                                          |
| 修改单个 API 的权限  | 定向覆盖受影响角色、接口及页面入口，涉及写入时核对 SQLite 与审计                  |
| 修改公共响应式布局   | 按测试策略核对四档视口、溢出与 computed style                                     |
| 修改巡检草稿保存     | 读取现役目录模块，验证管理员权限与乐观锁                                          |
| 审计指定动效         | 报告有证据的问题与未验证假设，保持只读                                            |
| 修复指定动效         | 完成实现和必要验收                                                                |
| 修改结算 PDF 汇总    | 核对两条渲染链路、跨页结果与前后端回归                                            |
| 清理项目指令         | 修改项目指令与引用，使用文档检查验证，保留模型配置、运行库及发布边界              |
| 准备云端发布         | 用 `verify:plan` 核对调用方和场景，执行 `verify:cloud`，打包后执行 `verify:image` |
| 明确要求云端完整回归 | 用 `verify:cloud -- --full`，默认 Chromium 和 WebKit，Firefox 按需启用            |
| 全系统 UI 审查       | 覆盖实际页面入口和典型状态，报告所请求范围内的验证和修复                          |
| 实现时发现旧计划落后 | 核对当前代码，自主处理范围内的常规差异                                            |
