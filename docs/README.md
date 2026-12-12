# 文档与维护入口

本目录帮助使用者、维护人员和开发者找到适合当前任务的文档。[Wiki 首页](../wiki/Home.md)是公开文档入口，`wiki/` 由 VitePress 构建到应用 `/docs/`。

## 按任务选择入口

| 你要做什么             | 文档入口                                                                                          | 内容                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| 第一次使用             | [快速开始](../wiki/快速开始.md)                                                                   | 登录并找到常用业务入口                       |
| 完成一项业务或运维操作 | [使用指南](../wiki/指南导航.md) · [运维导航](../wiki/运维导航.md)                                 | 业务步骤、部署、配置、权限、备份和故障排查   |
| 查询业务数据或维护助手 | [业务数据助手](../wiki/工作台导航.md#业务数据助手) · [助手查询契约](contracts/assistant-query.md) | 提问、查询权限、结果来源和接口规则           |
| 理解系统结构或接手开发 | [项目结构](../wiki/项目结构.md) · [开发导航](../wiki/开发导航.md)                                 | 系统分层、开发环境、实现和交付指南           |
| 查当前实现或开发约束   | [当前实现与兼容边界](contracts/current-baseline.md) · [契约索引](contracts/README.md)             | 生产入口、兼容边界、写入、UI、测试和发布规则 |
| 看版本变更和后续方向   | [更新日志](../wiki/更新日志.md) · [开发计划与进度](ROADMAP.md)                                    | 各版本的变更、近期交付证据和待规划事项       |

## 仓库内资料

| 位置                                                                    | 内容与使用边界                                                                                                |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| [`contracts/`](contracts/README.md)                                     | 按任务查当前规则、事实来源和验证要求                                                                          |
| [`archives/`](archives/README.md)                                       | 追溯当时的计划、决策、版本和验收结果                                                                          |
| `plan/`、`progress/`                                                    | 专项计划与交接记录。旧索引继续指向对应归档，新任务按需要留下记录                                              |
| `analysis/`                                                             | 专项分析和资料，结合各文件的日期与源码基线阅读                                                                |
| [数据架构与 SQLite 优化](analysis/2026-12-09-database-architecture.md)  | 数据模型、表关系、迁移保护、恢复验证和性能对照                                                                |
| [运行日志专项优化](analysis/2026-12-09-runtime-log-optimization.md)     | 反馈同步、写锁、结算及目录请求的日志归因和复测                                                                |
| [工作台轮询和长尾延迟](analysis/2026-12-12-runtime-log-optimization.md) | 生产请求分布、总览冷热对照、后台故障退避和复测边界                                                            |
| [日常任务与界面精简](analysis/2026-12-12-workspace-simplification.md)   | OA、医院 HRP、科研管理和实验动物管理的公开资料与日常工作对照                                                  |
| [桌面工作台](contracts/desktop-workspace.md)                            | [路由与角色](analysis/2026-12-12-desktop-coverage.md) · [验证记录](analysis/2026-12-12-desktop-validation.md) |
| [移动工作台](contracts/mobile-workspace.md)                             | [路由与角色](analysis/2026-12-12-mobile-coverage.md) · [验证记录](analysis/2026-12-12-mobile-validation.md)   |
| [媒体维护](media/README.md)                                             | 截图采集、原创图示、图注与引用来源的统一维护                                                                  |
| `templates/`                                                            | 按需使用的记录模板                                                                                            |
| [性能清单](PERFORMANCE_TODO.md)、[演示记录](DEMO_PREP.md)               | 原路径的历史索引                                                                                              |

## 维护与生成规则

从实际 Git 与 `package.json` 核对检出版本，从生产入口和调用链核对当前功能，从正式 Release 核对发布状态。验证矩阵统一维护在[测试策略](contracts/testing-strategy.md)，文档分层和同步规则见[文档系统契约](contracts/documentation-system.md)。

Wiki 接口清单由 `api-inventory.json` 与生成脚本维护，系统内更新记录由 `wiki/更新日志.md` 生成。派生文件通过各自的生成脚本更新。提交推送、正式发布收尾与生产部署按当前任务授权和[云端交付](contracts/cloud-development.md)执行，历史资料供追溯。
