# 桌面工作台维护约定

适用于 `/app` 桌面业务页、登录和公开入口。与[移动工作台](mobile-workspace.md)、[前端状态](frontend-state.md)、[写入安全与一致性](write-safety.md)共同使用。权限、金额、历史版本和附件来源遵守业务契约，组件不能改变这些规则。

## 选型和主题

- 先查项目锁定版本和 `antd` CLI 的 `info`、`semantic`、`token`。核对[面向智能体说明](https://ant.design/docs/react/for-agents-cn.md)、[设计规范](https://ant.design/design.md)、[设计原则](https://ant.design/docs/spec/introduce)和[完整组件文档](https://ant.design/llms-full.txt)。优先复用已有组件和适配层。新建控件时说明无法直接使用官方组件的原因及键盘、读屏、暗色和触控方案。
- `src/theme/visual-system.mjs` 的 `createTheme` 提供浅色、深色和动效开关。桌面正文 14/22，页面标题 24/32，分区标题 16/24，常规控件高度 32。间距使用 4 的倍数。桌面 Table 标准和紧凑模式单元格上下内边距分别为 8 和 6。移动端沿用触控尺寸，断点由 `useIsMobileLayout` 管理。
- 共用样式归 `src/styles/components.css`，导航归 `shell.css`，页面样式归 `src/styles/features`。在 `data-ui` 或 `data-feature` 作用域下使用语义变量，优先用组件 Token、语义槽位及布局属性。不要在业务页覆盖全局 Ant 类或另建主题。主题和断点切换不得重挂正在填写的表单。
- 登录表单、通用表格、详情和短任务沿用 Form、Table、Drawer 和 Modal。AI 对话沿用 Ant Design X。笼架图、专业图表、纸质模板与按日录入网格保留专用实现，复用外层工具栏、校验、反馈和权限。预览、打印、导出、下载遵循同一业务数据版本。

## 导航与可达性

1. 在 `state/workspaceViews.ts` 声明入口和权限，由 `features/shell/workspaceNavigation.ts` 和 `ReactWorkspace.tsx` 组装菜单。`DesktopNavigation` 从当前可见菜单生成面包屑和搜索选项，历史兼容入口只标位置。选择目标必须走 `guardedNavigate` 或 `guardedDocumentNavigation`，服务端仍独立授权。
2. Ctrl 或 Command 加 K 搜索页面。Enter 打开，Esc 取消并回到原控件。输入区和打开的弹窗优先处理键盘。图标按钮要有可访问名称，按钮和菜单项保留键盘焦点反馈。当前页首放标题、关键范围、主操作和次操作。选择时使用 `CommandBar` 的计数和清空入口。
3. 保存、写入或撤回前呈现对象、日期、数量和后果。提交中使用真实任务状态和防重复保护。长表单按任务分区，错误时保留输入并定位首错。未保存的内容通过 `useUnsavedChanges` 或现有导航守卫统一处理。抽屉和弹窗取消后恢复焦点，跳转详情时保留列表上下文。

## 业务列表

- 查询、排序、分页和选中逻辑归业务 hook。经 `useWorkspaceMemory` 恢复会话内的筛选、页码、页容量和排序，按需使用 `useWorkspaceScroll`。不要把 API 对象、筛选值、批量选择或草稿写进本机外观偏好。切换账号不得继承上一账号的列表状态。
- 对支持显隐的列表，在模块作用域声明有限的可选列键与中文名称。将同一份 `useListPresentation(listKey, labels, filters, sort)` 结果传给 `ListViewControls` 和 `DataTable`。列键使用稳定的 `key` 或 `dataIndex`。保留主标识、状态、金额、权限限制和操作列。筛选中、排序中的可选列自动显示。独立检索栏通过 `emptyHint` 描述当前范围。已应用筛选提供单项和全部清除，改变条件回到首页并清理已选项。
- 密度和显隐按账号、列表保存在 `cageledger:list-layout:v1:` 前缀下。列宽由 `useTableIdentity` 按账号和 `resizeKey` 区分。无法读取存储、格式错误、列已移除时使用默认值或仅保留有效键。恢复默认列和密度不会重置列宽。手机卡片按独立摘要配置展示。
- 表头与正文按同一规则对齐。文本靠左，数字、金额靠右，选择居中。金额保持业务单位和精度。固定操作列声明可容纳所有按钮的 `minWidth`。拖动和方向键均遵守该下限。对长字段用 `CellText` 或同等可展开方式提供原文。只让表格自身持有横向滚动。数量表、结算、单据跟踪及技术服务超过每页 10 条时按页容量启用固定表头，避免筛选使弹层重建。保持与粘性操作栏的距离。
- “选择本页”只影响当前可操作项。数量表与结算的表头可跨页全选，单据跟踪仅选择本页可锁定项。翻页、排序保留选择，范围变化使过期请求失效。跨页读到重复项或条数变化时取消本轮选择，请用户核对。已成功项退出待处理范围，失败项保留原因和重试路径。客户端检查无法替代服务端版本检查、幂等和授权。
- 结算列表只有在所选记录包含其他页时，才在发起、撤回、导出或下载前调用 `useSettlementSelectionCheck`。按当前筛选分批读取，每页最多 100 条，校验总数、编号唯一性、已选金额、项目归属及流程状态。全选另对照原集合和可用数量。核对失败保留勾选供重试，范围或结算内容变化时取消勾选、刷新并要求重新确认。翻页、离开和变更条件会中止未完成的核对。

## 加载、动效和回归

- 首次使用与内容匹配的 `PageSkeleton` 或模块骨架。后台更新保留最近成功结果，`ListRefreshStatus` 延迟 200 ms 显示，完成即撤下。桌面筛选条已提供状态时避免同时在表格上方留第二行。旧范围不可写，空数据与失败分开，保留重试。
- 路由变化只对位置提示做轻量过渡，避免重挂业务子树。筛选、抽屉与弹窗复用 Ant 动效，选择计数使用语义底色过渡。不要为每行启动独立动画。控件聚焦和布局恢复按真实生命周期处理，避免固定延迟。在 `prefers-reduced-motion` 下保留状态、焦点、关闭及回调。
- 通过项目受管入口运行受影响模块的单元及浏览器用例。新增路由同时更新 `tests/e2e/desktop-coverage.spec.ts`、移动清单和角色验证。隔离样本与复测方式见[桌面验证记录](../analysis/2026-12-12-desktop-validation.md)，页面归属见[桌面覆盖表](../analysis/2026-12-12-desktop-coverage.md)。
