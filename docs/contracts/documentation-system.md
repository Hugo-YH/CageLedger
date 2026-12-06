# 文档系统契约

## 目的

`wiki/` 保存 CageLedger 产品文档。VitePress 将同一份 Markdown 构建到应用 `/docs/`，使文档随安装版本分发。Gitea Wiki 通过链接提供应用文档和 `main` 分支的最新源文件。

当前版本与兼容边界统一从 [current-baseline.md](current-baseline.md) 核对；整个 `docs/` 的入口见 [README](../README.md)。页面存在、测试导入和旧更新日志不作为当前 UI 可达证据。

## 信息架构

| 区域       | 读者     | 内容                                           |
| ---------- | -------- | ---------------------------------------------- |
| 指南       | 操作人员 | 产品概览、业务流程、工作台导航和各业务模块操作 |
| 部署与运维 | 管理员   | 安装、环境变量、账号权限、数据、备份和故障排查 |
| 开发维护   | 开发人员 | 本地开发、架构、接口、UI 标准、测试和发布      |
| 更新日志   | 所有读者 | 按版本维护的用户可见变更记录                   |

首次使用从快速开始学习流程，日常操作按任务查阅指南，字段、命令和约束在对应参考页维护，原理说明链接到架构文档。现有栏目和访问路径继续用于导航。参考 [Diátaxis 文档分类](https://diataxis.fr/start-here/)。

仓库首页介绍系统和主要入口，[CONTRIBUTING.md](../../CONTRIBUTING.md) 提供开发流程，[工程文档索引](../README.md) 连接契约、计划和历史资料。参考 [GitHub 的 README 说明](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-readmes)与[贡献指南](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/setting-guidelines-for-repository-contributors)。

## 事实来源

| 文档内容                    | 权威来源                                                                                                 |
| --------------------------- | -------------------------------------------------------------------------------------------------------- |
| 依赖版本、命令和 Node 范围  | `package.json`、`.nvmrc`                                                                                 |
| Python 运行时和测试启动方式 | `.python-version`、`scripts/run_python.mjs`、`scripts/check_python_runtime.mjs`                          |
| 端口和开发进程              | `scripts/dev.mjs`、`vite.config.ts`、`server_app/config.py`                                              |
| 接口、权限和响应            | `server_app/web/router_registry.py`、实际 handler/service、`api-inventory.json` 与 API 契约              |
| 前端导航和工作区            | `ReactWorkspace.tsx`、`workspaceNavigation.ts`、`MobileNavigation.tsx`、角色／功能开关和实际 View        |
| UI 组件和应用内 Markdown    | `package-lock.json`、`src/react/components/ui/`、`src/react/components/MarkdownContent.tsx`、UI 组件契约 |
| 未接入的历史组件            | `frontend-lifecycle.json` 与 `check:frontend-lifecycle` 的生产依赖核对；测试路径单独解释                 |
| 业务规则和输出              | `src/domain/`、`server_app/domains/`、`src/react/print/`、`server_app/pdf/`                              |
| 云端发布和制品              | `cloud-development.md`、`cloud_release.py`、`cloud_registry.py`、受管打包脚本和运行环境锁                |
| Mac 手动备用发布            | `release_local.sh` 与 `release-engineering.md` 中的平台专用边界                                          |
| 在做和待排期的开发方向      | [开发路线图](../ROADMAP.md)与对应方案，已交付状态由实际入口及发布记录佐证                                |

## Gitea Wiki 同步

Gitea Wiki 使用独立的 Git 仓库。本站将它作为导航，既能打开当前安装版文档，也能在部署滞后或文档站不可用时阅读 `main` 上的同一份 Markdown。`docs/` 的工程内容从索引直接进入仓库。参考 [Gitea 项目 Wiki](https://docs.gitea.com/installation/comparison#general-features)。

- 在 `wiki/` 或 `docs/` 修改正文，合入 `main` 后 Gitea 源文档链接即可读到更新。应用文档在相应版本部署后更新。
- Wiki 首页源文件是 [`wiki-redirect/Home.md`](../../wiki-redirect/Home.md)。专题页根据 `wiki/.vitepress/page-routes.mjs` 生成链接；已有的迁移地址继续可用，独立 Wiki 页面和手写正文保留。
- 首页、页面路径或导航改变时，在同步后的源码上执行 `bash scripts/sync_wiki_local.sh --dry-run` 查看差异，再运行 `bash scripts/sync_wiki_local.sh` 更新 Wiki 并回读远端提交。云端使用 [Gitea 认证配置](cloud-development.md#进入现有检出)。普通正文更新由源链接反映。

## 代理指令

项目代理入口为 `AGENTS.md`，技能与指令维护见 [agent-instructions.md](agent-instructions.md)。开发验证统一维护在 [testing-strategy.md](testing-strategy.md)，其他文档引用该矩阵，不复制平行门禁。

## 修改规则

1. 新增或调整用户功能时，同步修改对应的指南页面。
2. 修改环境变量、端口、部署、测试或发布脚本时，同步修改运维或开发页面。
3. 修改 API、权限、缓存或数据模型时，同步修改开发参考页和相关契约。
4. 发布前在 `wiki/更新日志.md` 写入面向使用者的版本说明，再运行 `npm run release:notes:sync`。
   系统内更新记录与 Gitea Release 使用同一解析器；发布流程验证目标版本，并在创建／更新 Release 时写入完整 Markdown 正文。附件上传及公开后回读校验正文，说明缺失或不匹配不能报告发布成功。
5. 按 [测试策略](testing-strategy.md) 验证修改的文档；纯文字修改只检查修改文件的格式、lint、链接与 diff，不默认文档构建或完整检查。文档导航、结构、配置或渲染能力变化时按需运行 `npm run check:docs`。共享生产构建已包含文档，不再由 `check` 重复构建；共享构建关闭 Git 更新时间，使相同源码内容的输出可复用。

## 历史与生成内容

- [开发路线图](../ROADMAP.md) 汇总当前计划，详细方案可保留在 `plan/`。`docs/archives/` 保留历史记录，原计划、进度、性能和演示路径可保留短索引。涉及长期工程决策时，随约束说明背景、选择和后果，替代旧决定时链接新规则。参考 [Architecture Decision Records](https://cognitect.com/blog/2011/11/15/documenting-architecture-decisions)。
- `wiki/更新日志.md` 保留各版本当时的变更说明，不批量替换历史术语。当前使用说明另行修正。历史说明不授权当前写库、测试或发布。
- `wiki/API接口清单.md` 由 `api-inventory.json` 和 `scripts/api_inventory.py` 生成；`src/react/releaseNotesDocs.ts` 等由更新日志生成，不手工编辑派生内容。
- 新增 Wiki 页面同时登记 `.vitepress/page-routes.mjs`、侧栏和 `LLMs.md`。链接检查区分 VitePress 重写地址、Markdown 源文件与归档相对地址，不能仅靠文件是否同名判断。
- `wiki/LLMs.md` 直接发布为 `/docs/llms.txt`。机器索引用相对于 `/docs/` 的链接引用 Markdown 成品，例如 `./guide/getting-started.md`。检查构建后链接时同时核对 HTML 页面和 `.md` 源文入口。

## 写作规则

- 页面按任务组织，首屏说明适用对象、入口和完成结果。
- 命令、端口、路径、环境变量和角色名称使用可直接执行或定位的值。
- 页面使用相对 VitePress 链接；代码路径使用反引号。
- 历史背景进入 `docs/archives/`，当前文档只描述当前受支持行为。

## 图文与引用维护

- 使用、运维、开发分别由导航页承接；快速开始面向已有账号的首次操作，服务器安装由部署页维护，避免把开发环境要求放进日常业务步骤。
- 文档站保持 VitePress 结构，复用生成的品牌 Token；阅读字号和行距按长文场景设置。布局与样式只在 `wiki/.vitepress/theme/` 维护，不为文档修改工作台样式。
- 截图使用受管隔离环境与真实业务 API，数据必须虚构。采集使用显式文件目标 `documentation-capture.capture.ts`，不由普通回归自动收集；只写测试证据，成功并人工检查后才通过 `scripts/documentation/publish-screenshots.mjs` 显式推广。
- 截图原图和版本、日期、基准提交、视口及摘要清单位于 `wiki/public/screenshots/`；步骤、图注、替代文本与图片一起更新。不能把加载画面、错误状态或伪造界面作为正常操作示例。
- 原创 SVG 源定义位于 `scripts/documentation/generate-diagrams.mjs`，发布在 `wiki/public/diagrams/`。图示说明主线，权限、事务与例外以正文和代码为准，不以线性箭头省略业务状态边界。
- 图通过 `DocFigure` 提供说明、alt、原图入口和延迟加载；长表格在独立可聚焦区域内滚动，深色与窄屏保留阅读能力。结构性调整覆盖桌面、窄屏、横屏、深色主题与键盘焦点。
- 外部资源在引用附近用脚注标明原始 URL、来源版本或访问日期、参考范围；转载与改绘另标授权。项目原创图及自有截图不标作外部官方材料。
- 具体更新步骤和来源见 [媒体维护](../media/README.md) 与 [图文与引用规范](../../wiki/图文与引用规范.md)。自动生成的 API 清单、发行记录派生文件及历史归档保持原有维护方式。
