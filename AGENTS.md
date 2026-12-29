# CageLedger 代理工作规范

适用于仓库及子目录。按任务查阅相关契约和技能。历史资料位于 `docs/archives/`，供追溯使用。

## 完成标准与自主执行

- 以用户当前目标为范围，完成实现、相关验证和本次改动造成的问题修复。只要求分析或方案时交付对应结果。收到补充要求时结合已完成工作继续，用户明确替换或取消时切换。
- 自主定位、选择常规实现、编辑和运行相关隔离检查。业务规则有实质歧义、缺少关键输入或外部操作尚未获授权时才澄清。技能服从用户要求，因具体规则必须暂停时说明来源和待决定事项。
- 云端每轮修改通过相关验证后，及时提交并推送至 Gitea 对应开发分支。这是已授权的日常代码备份。推送前核对远端、保留其他改动，禁止强推。开发分支为 `main`、`beta`、`rc`，当前小功能和修复直接使用 `main`。详见[分支策略](docs/contracts/branching.md)。
- 用简洁中文交付改动、实际验证和仍未验证的范围。涉及页面时附实际本地地址，未启动时说明。

## 项目入口

开发环境见 [CONTRIBUTING.md](CONTRIBUTING.md)，Node 和 Python 版本见 `.nvmrc`、`.python-version`。`npm run dev` 启动页面 `http://localhost:5173`、API `http://127.0.0.1:5174`。页面异常先核对端口进程归属。Python 用 `node scripts/run_python.mjs` 调用 `.venv`，可由 `CAGELEDGER_PYTHON_BIN` 覆盖。

- **现役入口和兼容边界** [当前实现](docs/contracts/current-baseline.md)。核对导航、实际 View、hook 和 HTTP 链路，区分现役流程、兼容 API 与历史保留组件。测试或兼容导出本身不足以证明页面可达。
- **模块、状态与 API** [模块边界](docs/contracts/module-boundaries.md)、[前端状态](docs/contracts/frontend-state.md)、[API 契约](docs/contracts/api-contracts.md)。React 页面在 `src/react/features/`，请求在 `src/react/api/`，类型在 `src/contracts/`，后端业务在 `server_app/domains/`。
- **权限、写入与迁移** [写入安全](docs/contracts/write-safety.md)。
- **界面与交互** [组件标准](docs/contracts/ui-component-standard.md)、[交互系统](docs/contracts/ui-interaction-system.md)、[样式归属](docs/contracts/style-ownership.md)、[操作反馈](docs/contracts/ui-feedback.md)、[主题与颜色](docs/contracts/ui-color-system.md)、[Ant Design 规范](docs/contracts/antd-design-language.md)。
- **测试、打印和代码质量** [测试策略](docs/contracts/testing-strategy.md)、[代码质量](docs/contracts/code-quality.md)。
- **文档与代理指令** [文档入口](docs/README.md)、[文档系统契约](docs/contracts/documentation-system.md)、[代理指令维护](docs/contracts/agent-instructions.md)。
- **云端与发布** [云端开发和交付](docs/contracts/cloud-development.md)、[发布工程](docs/contracts/release-engineering.md)。

## 业务边界

- IACUC 是笼卡、占用、数量统计表和结算的核心业务键。Animal Record ID 持久标识笼卡实例，实验、繁殖、取材继续沿用。`项目来源` 是财务字段 `funding` 的权威来源。“已取材”和“设为空”保持独立语义。
- 数量统计表是正式饲养费结算来源。动态笼位图计费及其历史视图保留，默认菜单不开放为正式结算入口。笼位管理照常运行。数量统计表转入转出同步目标伦理、镜像记录和结算结果。
- 项目负责人减免按 PI 总额度、IACUC 有效期、优先减免设置和逐日笼数分配。结算单按月、按项目负责人汇总，IACUC 和设施保留为明细维度。
- 报销登记与补录经「结算管理 → 单据跟踪」完成，流程阶段和锁定归档分别表达。旧报销台账、应收和核销 API 及历史数据保留。
- 房间管理员只在授权房间写设施数据。数量统计表跨房间录入、结算导出和发起按现行业务授权执行。结算、权限、转移和状态推进改动同时验证前端、API、SQLite 和审计日志。

## 工程与数据边界

### 数据安全与一致性（最高保障等级）

- 数据安全与一致性是业务变更的最高优先级和合入条件。权限、历史证据、金额、数量、业务版本及审计的正确性优先于交付速度、界面便利和缓存命中率。发现风险时停止相关写入或交付，说明受影响的数据和恢复路径。
- 同一业务单据的查看、打印、导出、下载、批量打包和助手查询共享权威来源、业务口径和授权规则。已归档单据绑定签发时的快照，草稿绑定本次读取的来源版本。不同的日期范围、统计单位或业务状态在界面和文档中注明。
- 有副作用的操作在服务端按最小权限校验身份、数据范围、状态和版本。业务变更、关联更新以及持久审计同事务提交，发生冲突或证据不足时终止，并明确反馈。金额、数量、归属缺失或有歧义时保留待确认状态。历史修正需要独立授权、影响评估、可恢复方案和可追溯记录。
- 能改变业务内容的输入都参与缓存版本或失效。涉及跨模块单据、状态转换、数据迁移或批量操作时，验证普通入口与相关变体使用相同来源，覆盖越权、并发、部分失败及历史数据兼容。细则见[数据安全与一致性契约](docs/contracts/write-safety.md)。

### 实现边界

- 页面经 typed hooks 请求。TanStack Query 管业务数据，UI reducer 管显示偏好，高频草稿留在局部。写入精确失效查询键。
- HTTP handler 管鉴权与响应，领域 service 管事务、校验、审计和缓存，repository 管 SQL 与兼容读写。新增业务进入领域层。新增或修改业务数据时维护[助手查询契约](docs/contracts/assistant-query.md)和查询目录，登记可查字段、口径、权限、稳定关联和定位 ID，复用领域服务提供只读查询。
- 测试使用明确隔离的数据，`localhost` 本身不足以证明数据可丢弃。禁止直接改 SQLite、WAL 或运行时 JSON，禁止手工修改 `data/`、`web-dist/`、`dist/`、`node_modules/`。迁移保持幂等和旧库回填，移除旧字段、payload 或兼容迁移需在明确的迁移范围内。
- 通用控件优先复用 Ant Design 和项目适配层。手机输入、选择、日期和开关使用响应式适配层，AI 助手首次打开时再加载 Ant Design X。原生交互例外见 [UI 组件标准](docs/contracts/ui-component-standard.md)。主题以 `src/theme/visual-system.mjs` 为准，布局归属见 `src/styles/style-ownership.json`，`src/styles.css` 只负责样式入口。

## 验证范围

- **日常修改** 开始任务时用 `export CAGELEDGER_TASK_BASE=$(git rev-parse HEAD)` 记下起点，跨会话继续使用同一提交。先用 `npm run verify:plan -- --daily` 核对已提交、暂存、未暂存、新增、删除及重命名文件，再用 `npm run verify:daily` 或等价的定向入口，按[测试策略](docs/contracts/testing-strategy.md)集中验证受影响行为，最后运行 `git diff --check`。纯 Markdown 或代理说明只查格式、链接和引用。提交、推送不追加全量回归、构建或打包。
- **定向检查** 用 `test:target`、`test:related`、`test:python:target` 指定目标，补齐动态加载和跨语言调用。局部 UI 修改确认相关页面和交互，结构性改动做四档验收。需要验证实际构建时给 `verify:browser` 指定 spec 或文件行列。不带目标的常用入口按任务差异过滤到相应层。
- **禁止隐式全量** 仅在用户明确要求时传入 `--full`。基线、映射或依赖不完整时先补齐，再复核计划。仍为 `blocked` 时报告 `uncovered` 并暂停相关发布。禁止通过别名、嵌套脚本、改小发布基线、忽略失败或关闭资源保护绕过门禁。
- **扩大范围** 按实际调用链补测关联模块。涉及结算汇总表时核对 `src/react/print/settlement.ts` 和 `server_app/pdf/documents.py`，保留两端等价回归和跨页断言。
- **云端发布** 打标签前用 `npm run verify:plan` 核对从上一正式版到工作区的范围，再用 `npm run verify:cloud` 执行。共享文件按实际调用方选测，核对计划中的 `dependencies` 和 `image`。依照[发布选测规则](docs/contracts/testing-strategy.md#云端发布按改动验收)处理基线缺失或无法确定影响的情况。明确要求全量时用 `npm run verify:cloud -- --full`，无需叠加 `check` 或 `verify:full`。浏览器默认 Chromium 和 WebKit，Firefox 仅按需加 `--with-firefox`。WebKit 结果不能标为 Safari 真机实测。
- **执行与证据** 完整检查及浏览器使用受管入口，保留宿主锁、隔离数据、每组浏览器单 worker、资源保护和退出证据。Linux 由受管入口按资源预算分阶段调度独立静态检查、Vitest 文件、隔离 Python 模块和独立浏览器组。Mac mini 仍一次一组。跨浏览器覆盖按稳定标签和清单核对。失败先定位原因，再续跑原命令。独立的 Playwright 用例按引擎和用例 ID 复核证据，优先补跑上轮失败项。只改浏览器用例时保留无关的 Python、Vitest 和构建结果。共享状态、串行套件及无法可靠拆分的文件整体复核。交付时区分实测、复用和未覆盖范围，零用例、跳过和资源中止均不计通过。

## Skill 与代理分工

按实际需要选择技能。Ant API 查询用 `antd`，界面一致性审查用 `antd-ui-audit`，巡检目录与参考图维护用 `inspection-catalog-editor`。编写 Ant 组件前查询锁定版本的组件 API、弃用项与语义槽位，视觉审查使用官方 [Design.md](https://ant.design/design.md)。专项设计、动效、选库与规划按技能触发范围使用。局部修改无需默认全仓扫描、阶段计划或多代理审查。

主代理、子代理和 `/review` 的项目默认模型统一由 [Codex 配置](.codex/config.toml) 指定，推理强度和上下文沿用客户端设置。主代理直接处理小修，按需委派独立的只读调查或边界清楚的实现任务。同时最多一名子代理，子代理不继续委派。派发时明确目标、读写范围、约束和验收，交回时附证据和未验证项。关键结算、减免、权限、迁移、最终审查及提交推送归主代理。同一问题连续两轮修复仍失败，或遇到业务歧义与越界依赖，交回主代理。详见[代理指令维护](docs/contracts/agent-instructions.md)。

## 发布与部署边界

- 日常推送属于代码备份。构建、标签、发布和生产部署按各自授权执行。正式发布使用同一源码的验收、产物和凭据。打包后、打标签前执行 `verify:cloud` 输出的 `npm run verify:image` 命令，按本次计划验收实际 ARM64 归档。发布最新正式版时，确认 Gitea 的最新正式版本，再更新 `latest` 并回读核验其 ARM64 索引。具体步骤见[云端交付](docs/contracts/cloud-development.md)和[发布工程](docs/contracts/release-engineering.md)。
- 云端负责日常开发、验收与授权的 ARM64 构建。Gitea 托管代码、Packages 与 Release。生产目标 DS223 只构建 `linux/arm64`，保留历史 AMD64 制品。使用 `runtime-image.lock.json` 与已验证依赖层，显式 `npm run runtime:refresh` 才刷新运行环境。
- 离线源码包由 Gitea 本地构建，云端临时源码包仅供来源核验。Release 默认提供来源与摘要清单和拉取指引，离线镜像仅按显式 `--offline-image` 上传和回读校验。保留既有版本、标签和凭据身份。发布默认不签名，按需显式 `--sign`，保持个人 Git 签名配置。Mac mini 仅作手动备用。
