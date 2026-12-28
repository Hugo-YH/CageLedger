# CageLedger UI 组件标准

## 组件来源

- 桌面端优先使用 `antd`，移动端以 `antd-mobile` 为主组件库。新功能先查官方组件，再查项目封装。例外及实测要求见[移动工作台维护约定](mobile-workspace.md)。AI 助手界面使用 `@ant-design/x`。
- `src/react/components/ui/` 是页面使用的统一适配层。
- 页面标题和常用操作统一通过 `CommandBar` 的 `title`、`description`、`context`、`actions` 与 `primaryAction` 呈现。`description` 显示为标题后的问号帮助，`WorkspaceToolbar` 完整转发这些配置。区域工具栏使用 `titleSize="section"`，同一区域共用一个标题。
- 页面级工具栏放在正文卡片外，与工作区内容边界对齐。页面边距由工作区统一提供。格式、大小限制、默认值和常规操作规则放入最近的标题或字段标签后的问号帮助，分别使用 `HelpPopover` 和 `FormFieldLabel`。必填标记、校验错误、当前状态、操作范围和提交前需知的后果直接显示。
- 页面组件优先组合 `ActionButton`、`CommandBar`、`WorkspaceToolbar`、Ant `Form`、`Table`、`Card`、`Empty` 与 `Result`。弹窗和抽屉使用适配层 `Modal`、`Drawer`，通过常驻 `ModalPresence` 管理条件挂载与同槽切换；底层仍为 Ant 组件，不叠加自定义入场 CSS。
- 通知和操作反馈的 Notification／Message／Alert 选择、公共入口、异步边界和迁移要求统一见[通知与操作反馈契约](ui-feedback.md)，不在业务页另定分类或并行通知系统。
- 笼位图、数量台账网格、巡检评分、图表与打印模板可保留专用 DOM；数量台账中的输入、选择、日期与确认操作使用 Ant `Input`、`Select`、`DatePicker` 或 `Modal`，通用操作、状态与浮层使用适配层。

### 响应式控件与原生例外

- 输入、文本域、搜索、常规单选、日期和开关优先复用 `ResponsiveInput`、`ResponsiveInput.TextArea`、`ResponsiveSearch`、`ResponsiveSelect`、`DateInput` 和 `ResponsiveSwitch`。适配层集中维护受控值、表单状态、禁用、可访问名称与焦点。
- 普通单选和日期在手机上使用底部面板。桌面与手机沿用相同字段值、校验和清除语义。多选、远程搜索、数字输入、datalist 及需要读取粘贴内容的文本域可保留能完整支持其行为的 Ant 控件。
- 浏览器文件选择、可键盘操控的移动导航、笼位网格、扫码命中区域和打印允许使用原生交互实现。确需原生数字输入或带 datalist 的输入时，保留对应浏览器语义。其他原生业务控件按文件和用途登记在 `scripts/check_ui_contract.mjs`。
- 助手首次打开后加载 `Bubble.List`、`Sender`、`Welcome` 和 `Prompts`。页面保留查询状态和权限逻辑，证据与反馈继续使用已有业务组件。使用组件语义样式和项目主题。见 [Ant Design Mobile](https://mobile.ant.design/) 与 [Ant Design X](https://x.ant.design/)。
- 应用内的助手回答和反馈正文通过共享的 `MarkdownContent` 使用 `@ant-design/x-markdown`。将原始 HTML 显示为文字，外部图片显示为占位文字，链接沿用应用的 URL 校验。文档站使用 VitePress 的渲染链路。

## 视觉与交互

- 已保存数量统计表的行内操作直接显示“预览、编辑、删除”：预览为淡蓝色，编辑为实心蓝色主按钮，删除为 danger；桌面按钮等宽 64px、默认高 32px、间距 8px。保留删除确认，不为唯一的删除动作增加“更多”。

- 每个操作区最多一个 `primary`；常规操作使用默认按钮；明确标记的低频操作进入“更多”，行内通常最多两个常用动作。单据跟踪保留固定三槽：左侧登记使用实心蓝色主按钮、查看使用淡蓝色按钮，中间撤回使用 danger，右侧锁定使用实心紫色白字，解锁使用淡紫色按钮，与已归档状态标签保持语义一致；不可用的槽位留空，不把唯一附加动作收进“更多”。破坏性操作使用 danger 并保留确认。
- 桌面控件 `32px`、紧凑操作 `24px`；手机表单控件 `40px`、输入文字 `16px`，按钮触控目标至少 `44px`。
- 主题唯一来源是 `src/theme/visual-system.mjs`。ConfigProvider 直接消费；`scripts/generate_theme.mjs` 从相同算法生成 `brand-tokens.css`，`tokens.css` 只保留语义映射；文档站消费相同变量。
- 正文 14px/22px，说明 12px/20px；页标题 24px/32px，分区标题 16px/24px；正文 400、标题 600。页面桌面内边距 24px、手机 16px。普通编辑表单最大 1200px，桌面两列、手机一列，专用矩阵独立横向滚动。
- 页面工具栏在桌面端最小高 64px，内边距 12px/24px，在手机端最小高 56px，内边距 8px/16px。区域与无标题工具栏最小高 48px。标题和按钮垂直居中，窄屏换行后高度随内容增加，保持标题字号和触控目标尺寸。
- 工具栏左侧保留标题、说明入口、状态与选择数量；任务操作按钮统一放在右侧操作区，包含“清空选择”。窄屏换行后操作区仍靠右。
- Tooltip 用于简短说明，Popover 用于可点击说明，Modal 和 Drawer 用于完整任务。
- 表单中由系统计算、目录或配置带入且不允许修改的值统一使用 `ReadOnlyInput`：主题灰底、禁止编辑光标与悬停说明，保持原生只读语义、键盘聚焦和选中复制。允许人工修订的自动预填继续使用可编辑控件；日期／选择器内部的只读输入和粘贴接收区不应用此样式。
- 数量表可修订预填值按当前 IACUC 来源区分待匹配、来源未提供、自动带入与人工修改；恢复来源由用户显式触发。校验复用领域规则，在对应字段关联错误并聚焦首错，行草稿及行错误保持局部状态。
- 交回登记和补录报销单在校验、保存或附件上传期间同步保护取消、关闭、Esc 与遮罩关闭；辅助资料读取失败提供原位重试并保留草稿。已完成合格证识别可显式载入已有结果，替换人工明细需确认，来源版本变化时保留草稿并重新核对。
- 图标按钮提供 `aria-label` 和 Tooltip；表单错误与字段使用 `aria-describedby` 关联。
- 首屏远程数据、路由懒加载和详情弹窗加载统一使用 `PageSkeleton` 与对应平台的 `Skeleton`。骨架屏提供 `role="status"`、`aria-busy="true"` 和明确加载名称；错误态继续使用 `PageState`，空态继续使用 `Empty`。

## 按钮与操作菜单图标

- 页面工具栏、任务执行按钮与“更多”菜单使用前置 Ant 图标；同一组避免图标与纯文字混用。同一动作跨页面复用 `src/react/components/ui/ActionIcon.tsx` 的显式语义映射，特殊业务动作可明确指定 Ant 图标。不从按钮文案自动猜测图标，不使用 CSS 伪元素补图标。
- `lowFrequencyActions.icon` 与 `responsiveActions.icon` 为必填。普通工具栏的单个低频动作直接显示，两个及以上进入“更多”。已启用 `responsiveActions` 的移动页面使用一个“本页操作”菜单，按[公共工具栏规则](ui-interaction-system.md#公共工具栏)保留页内主操作。加载中保留操作名称、禁用与防重复机制。辅助图标设为 `aria-hidden`，文字继续作为可访问名称；纯图标操作提供名称与 Tooltip。
- 紧凑表格行操作保持纯文字，特别是已保存数量统计表、单据跟踪的固定按钮槽；不改变既有尺寸、语义颜色及顺序。筛选弹窗的清空／应用、分页、状态选择和表单确认／取消页脚也保持纯文字；输出与任务执行分组仍按任务动作规则配置图标。
- 图标只增强动作识别，不新增按钮、不更改权限、确认流程或回调。菜单图标由类型检查约束，工具栏的直接按钮由 UI 契约检查约束。

## 响应式与动效

- `768px` 及以上使用桌面 Ant Layout；小于 `768px` 使用 antd-mobile TabBar 与 Popup。
- 动效使用官方 `motionDurationFast/Mid/Slow`（100/200/300ms）及组件对应的缓动 Token。按钮不统一缩放或位移，不添加整页入场和批量行延迟动画。
- 运营工作台和公开入口不使用持续循环的装饰动画；无限动画仅允许用于明确的加载指示器。
- `prefers-reduced-motion` 下保留状态色与透明度，移除位移与缩放。

## 布局归属与改动流程

- 一个组件的网格、尺寸、间距和断点只由一个样式层负责。唯一归属登记在 [`style-ownership.md`](./style-ownership.md) 与 `src/styles/style-ownership.json`；Shell 规则归属 `shell.css`，通用组件归属 `components.css`，领域页面归属对应 feature CSS，Ant Token 覆盖归属主题层。
- 通用样式只定义 Token、基础状态和跨页面可复用行为。通用样式不得直接改变业务组件的 `grid-template-columns`、固定宽度、定位或断点布局。
- 领域组件使用完整的作用域选择器，例如 `.animal-management-workspace .inspection-module-picker`。组件改造同步清理旧 class、旧媒体查询和已失效的同名选择器。
- 同名 class 出现多个定义时，变更前必须列出来源、加载顺序和适用断点；完成后保留唯一的布局定义，状态样式通过修饰类或 Ant 状态类补充。
- 自适应网格优先使用 `repeat(auto-fit, minmax(...))`；桌面、平板与移动端分别验证列数、最小宽度、文字截断和操作可达性。固定窄列只用于明确的紧凑控件。
- 页面结构性改动或样式冲突排查时，检查受影响的 computed style：`display`、`grid-template-columns`、`gap`、`min-width`、`overflow`、`position` 和 `z-index`；局部小改的验证范围按测试策略确定。

## UI 回归门禁

- 验证范围统一遵守 [测试策略](testing-strategy.md) 的局部小改与结构性改动分级，不因涉及表单、弹窗或浮层就默认四档视口和全套检查。
- 只覆盖本次受影响的默认、hover、focus-visible、disabled、loading 和内容溢出状态；交互改变时检查对应键盘焦点与关闭/返回路径。
- 截图差异出现时先定位样式来源与 computed style，再修改组件规则。禁止连续叠加页面级覆盖规则处理同一视觉问题。
- 组件存在遗留样式时，任务验收包含“旧规则已删除或已迁移”的代码检查；保留规则需写明仍服务的组件与断点。

## 项目门户

- `/` 提供公开项目门户，只呈现产品定位、能力、流程和资源入口。
- `/app` 是登录、会话判断和运营工作台的固定入口；公开扫码路径继续独立。
- 门户使用 Ant `Layout`、`Typography`、`Button`、`Card`、`Steps`、`Tag`、`Anchor`
  与 `Divider`，共享主题 Token，不读取任何业务数据。
- 桌面端使用顶部锚点导航；移动端保持单列内容与固定系统入口。

## 质量门禁

- `npm run check:ui-contract` 校验适配层、工具栏图标、原生控件例外、已移除的 Ant 样式选择器、动效和层级。运行 `npm run check:style-ownership` 核对样式归属和 Ant 选择器边界。运行 `npm run check:antd-design` 执行本地 `antd doctor`、`antd usage`、`antd lint` 并输出机器可读报告。
- 按[UI 回归流程](testing-strategy.md#ui-回归流程)选择检查。局部调整核对目标页面和相关操作，公共布局、响应式断点等结构性改动覆盖四档视口、主题及受影响页面。云端发布按[选测计划](testing-strategy.md#云端发布按改动验收)执行，不另跑一次完整 `npm run check`。
