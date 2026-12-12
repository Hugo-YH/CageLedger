# UI 组件标准

工作台以 Ant Design 为基础，移动导航与适合触屏的表单控件使用 Ant Design Mobile。通过 `src/react/components/ui/` 的适配层统一交互、主题和可访问性。组件 API、弃用通知和语义样式以 `package-lock.json` 锁定的版本为准。

## 组件选型

| 场景            | 标准组件                                                               |
| --------------- | ---------------------------------------------------------------------- |
| 页面框架        | `Layout`、`Sider`、`Menu`、`Breadcrumb`                                |
| 页面操作        | `Button`、`Space`、`Dropdown`、`Tooltip`                               |
| 表单            | `Form`、`Input`、`Select`、`DatePicker`、`Switch`、`Upload`            |
| 列表与筛选      | `Table`、`Pagination`、`Tag`、`Badge`                                  |
| 反馈            | `App.useApp()`、`message`、`notification`、`Result`、`Empty`           |
| 浮层            | 适配层 `Modal`、`Drawer` 与 Ant `Popover`、`Image.PreviewGroup`        |
| 触屏导航与表单  | `TabBar`、`Popup`、响应式输入、单选、日期和开关                        |
| 助手对话        | Ant Design X 的 `Bubble.List`、`Sender`、`Welcome`、`Prompts`          |
| 应用内 Markdown | 共享 `MarkdownContent`，底层为 `@ant-design/x-markdown` 的 `XMarkdown` |

新增界面先检索已锁定版本的 Ant Design、Ant Design Mobile 或 Ant Design X，再检查项目适配层能否支撑需求。笼位图、数量网格、巡检评分和打印等专用界面复用主题 Token 与通用交互。可运行 `npm run check:antd-design` 核对组件使用，并按[测试与质量](/development/testing-and-quality)验证实际表现。 [Ant Design](https://ant.design/components/overview-cn) · [Ant Design Mobile](https://mobile.ant.design/) · [Ant Design X](https://x.ant.design/) · [Design.md](https://ant.design/design.md)

## Markdown 与结构化明细

- 助手通过 `textFormat: "markdown"` 声明回答或澄清说明的排版，普通文本按原文显示。反馈正文与回复支持 Markdown。
- 网页工作台和手机浏览器复用 `MarkdownContent`。应用将原始 HTML 显示为文字，外部图片显示为占位文字，链接经应用校验。反馈中的图片请通过附件上传。 [XMarkdown](https://x.ant.design/x-markdowns/introduce)
- 查询结论可以使用 Markdown。需要分页、定位或逐条追问的业务记录由助手明细组件展示，桌面使用 Ant `Table`，手机显示列表。 [业务数据助手](/guide/navigation#业务数据助手)

## 操作层级

- `primary`：每个操作区的主任务，例如保存、提交、发起流程。
- `default`：常规操作，例如新建、打印、导出。
- `text` 或 `link`：低频跳转和辅助操作。
- `danger`：删除、撤销和作废，始终搭配确认流程。
- `icon`：紧凑操作，提供可访问名称和 Tooltip。

所有按钮提供默认、悬停、按下、焦点、禁用和 loading 状态。重复提交通过 loading 与禁用状态控制。

## 表单、表格与浮层

- 表单使用标签、必填标记、就近错误信息和字段帮助。输入框、选择框与日期选择器按同一列宽和高度布局。
- 表格使用服务端分页、表头筛选与排序、数值右对齐、状态 Tag、固定操作列和横向滚动边界提示。默认顺序保持表头中性，其他顺序用箭头标出方向，读屏保留排序语义。桌面的列显隐与密度合并在分页旁的齿轮按钮内。
- 筛选后显示生效条件，勾选后显示已选数量和批量操作。任务进行中保留进度，明确显示失败项及核对办法。没有可处理记录时收起选择操作区。
- 操作说明放在标题或字段旁的问号气泡，短提示使用 Tooltip。校验错误和操作风险在相关步骤直接提示。浮层使用 Portal，避开视口、安全区、导航和其他浮层。
- Modal 使用紧凑标题栏、可滚动正文和固定底部操作区；关闭后焦点返回触发元素。

## 动效与可访问性

动效使用 Ant 官方 100/200/300ms 与命名缓动，取消统一按压缩放和整页入场。`prefers-reduced-motion` 保留业务状态反馈，状态推进不依赖动画结束。交互控件保留可见焦点和键盘路径。

主题唯一来源为 `src/theme/visual-system.mjs`。应用直接消费，CSS 与文档站变量由 `node scripts/generate_theme.mjs` 派生。桌面正文 14px/22px、控件 32px；手机输入文字 16px、控件 40px、按钮触控目标至少 44px。页面标题 24px/32px，分区标题 16px/24px。普通表单最大 1200px、桌面两列、手机一列。关键动作保持可见，明确标记的低频操作进入“更多”。报告与打印使用专属版式。

完整约定见仓库的 [UI 组件契约](https://git.cellnucle.us/hugo/cageledger/src/branch/main/docs/contracts/ui-component-standard.md)、[Ant Design 视觉语言](https://git.cellnucle.us/hugo/cageledger/src/branch/main/docs/contracts/antd-design-language.md)和[交互系统](https://git.cellnucle.us/hugo/cageledger/src/branch/main/docs/contracts/ui-interaction-system.md)。

## 文档站的设计边界

业务工作台使用 Ant Design，文档站使用 VitePress；两者共用生成的品牌 Token。文档采用适合长文的行距、内容宽度、标题层次与可滚动表格，图示保留标题、替代文本和图注。文档排版和外部设计依据见[图文与引用规范](/development/documentation-media)。
