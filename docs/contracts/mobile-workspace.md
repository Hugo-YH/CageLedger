# 移动工作台维护约定

适用于公开入口、工作台及从工作台打开的所有弹层。逐页入口、操作与角色见[路由覆盖表](../analysis/2026-12-12-mobile-coverage.md)。开发新功能时先检查两个官方组件目录和 `src/react/components/ui/`。有合适的官方组件就使用该组件。需要组合时写明特殊业务约束、无障碍行为、桌面分支和回归用例。

## 版本和边界

- 以 `src/theme/visual-system.mjs` 的 `mobileBreakpoint` 为准。小于 768 CSS 像素用 Ant Design Mobile，768 及以上用 Ant Design。以可用宽度判定，平板分屏会切换视图。宽横屏可收起桌面侧栏。不能靠同时挂载两套页面再用 CSS 隐藏。
- 当前锁定 `antd-mobile@5.43.0`、`antd@6.7.2`、React 19.2.7、TypeScript 6.0.3 和 Vite 8.1.6。复核 npm 稳定版并用安装命令重新解析后，依赖清单与锁文件无差异。保留 `@react-spring/web@10.1.2` 的 React 19 兼容覆盖。升级时核对 lock、peer 和实际渲染，勿单独替换动画依赖。
- 参考[官方入口](https://mobile.ant.design/zh)、[同版本中文快速上手](https://github.com/ant-design/ant-design-mobile/blob/v5.43.0/docs/guide/quick-start.zh.md)、[组件文档与实现](https://github.com/ant-design/ant-design-mobile/tree/v5.43.0/src/components)及[React 19 适配](https://mobile.ant.design/zh/guide/v5-for-19)。快速上手的 React 列表只写到 18，安装包的 peer 含 19。在 `mobileRender.ts` 以 `unstableSetRender` 注册 createRoot 并异步卸载，保证命令式弹层使用当前 React。升级大版本时重新核对。
- 项目构建目标为 ES2022。官方文档中 iOS 10、Chrome 49 的示例依赖额外转译，不能据此承诺本系统支持这些版本。重点复测受维护的 Safari、Chrome、Edge，检查动态视口、容器滚动、文件 API、相机和安全上下文。

## 页面与交互

1. 路由由 `App.tsx` 分发。工作台沿用 `ReactWorkspace`、`workspaceNavigation`、角色、业务开关和房间授权。公开笼卡只能显示公开查询返回的内容。工作台以视图键切换，保留既有公开链接和活动页恢复规则。不能通过 URL 或本地状态扩大权限。
2. 把取数、权限、表单草稿和校验放在响应式分支外。工作台保持按业务模块懒加载，移动菜单单独动态导入。桌面与手机共享 query key、失效策略和请求函数。视口切换不创建第二组轮询。媒体查询按条件共用监听，最后一个订阅者卸载时移除原生监听。已打开的编辑层保持当前实现至关闭，以免旋转丢稿。
3. 页面头用 `CommandBar`。手机呈现 NavBar、操作区和可收拢的筛选条件。主要任务直接显示，附加操作进入 ActionSheet，有操作时才显示入口。有选择时显示已选数、选择范围和清空动作。任务进行中保留真实进度。底部 TabBar 只放角色可到达的高频模块及更多入口。「本页操作」和助手分别悬浮在底栏上方左右两侧，出现任一按钮时，工作区末尾为它留出滚动空间。全屏笼架隐藏助手和底栏，保留可执行的笼位操作。
4. 平面分页列表给 `DataTable` 传 `mobileSummary`，按列键指定首要字段和顺序。第一项为卡片标题，以下为摘要，其余在“详情”中按需挂载。列名须有可读的文字或 label。选择和操作使用 `selection` 与 `actions` 列并复用业务回调。分组表头、合并单元格、任意 rowSelection、树形或虚拟数据要单独设计。授权字段先在数据层和列定义排除，禁用状态不能仅靠颜色表示。
5. 手机列筛选通过底部弹层搜索、勾选、排序和应用。取消或返回不应用草稿，日期按原粒度处理。跨页全选沿用服务器筛选和原权限，切换范围时清除过时选择。财务对账应保留总数、页码和条数，避免滚到底部自动追加导致选择范围含糊。反馈可下拉刷新。仅为无固定页界的连续内容考虑 InfiniteScroll。
6. 新表单使用 Form 和 Form.Item，已有桌面表单管理器可作为共享校验边界。原生 form 内用 List 分组，禁止嵌套 form。输入使用 ResponsiveInput、ResponsiveSelect、DateInput、ResponsiveSelector、SelectionCheckbox 和 Stepper。通用选择器只接管能完整映射的属性，远端联想、树型层级、精度和动态校验保留业务适配。原有收款、单价、报销、历史金额禁止在视图重算。首个错误应能获得焦点，并保留字段说明。
7. `Modal`、`Drawer` 和 `useResponsiveConfirm` 负责设备分流。手机长任务使用 Popup 和独立可滚动正文，短确认用 Dialog。提交时阻止双击、退出和重复确认，失败保留草稿及重试。未保存离开继续经共享守卫。返回按最上层关闭，焦点回到触发器。历史记录只写弹层标识。页面导航使用原来的受保护切换，未新增业务路由历史。
8. HTML 初始占位保持品牌标志，React 接管后手机启动用 Skeleton。会话服务不可用或初始化异常由 AppLoadError 以 createErrorBlock 和重载按钮恢复，恢复能力随入口打包。工作台首次加载用 PageSkeleton，已有数据刷新时保留内容及局部进度。空、失败分别用 Empty 与 ErrorBlock。短反馈使用 Toast。多任务并发、可追踪的同键进度与重试使用已有 TaskFeedback 队列，禁止用计时动画伪造进度。会话范围变化要释放监听和通知，丢弃旧查询结果。
9. `WorkspaceMemory` 只在当前授权范围的内存中保存筛选、页码、滚动位置等。进入详情或确认离开前拍快照，回列表等数据就绪再定位，页码越界仅在真实响应后修正。不得把附件、业务明细、敏感搜索或跨页授权对象放进历史记录及持久化存储。会话变化由现有 session 事件与身份复核处理，服务端对每次写入独立鉴权。

## 视觉、输入与可访问性

- 品牌源由 `visual-system.mjs` 生成 `brand-tokens.css`。主题语义经 `tokens.css` 和 `features/antd-system.css` 映射到 `--adm-*`，桌面由 ConfigProvider 读取。明暗主题共用成功、警告、危险和信息语义。控件圆角、间距、字号、文本颜色与对比度按[视觉契约](antd-design-language.md)。新增样式在 `src/styles/index.css` 和 `style-ownership.json` 同步登记，使用业务边界或移动组件自身类名，避免全局修改桌面控件。
- 页面边距 16px，字段文字 16px，输入基本高度 40px，主要按钮和点击区域目标 44px。处理长中文和混合编号，完整内容可查看或复制。局部比较区实际溢出时提供键盘焦点和读屏说明，避免在每个列表或每页明细上方重复滚动教程。图标提供名称，键盘能关闭菜单或弹层并找回原焦点。
- `mobileViewport` 共用 visualViewport 事件，在支持的设备上用可视高度和偏移调整弹层和粘性操作。无该接口时退回动态视口单位。底栏使用 SafeArea 和安全区变量，正文内滚动。遵循 `prefers-reduced-motion` 减弱动画偏好，避免额外入场动画或在弹层上覆盖官方拖动手势。

## 特殊业务

- 进入系统、外链与文档保留真实链接，允许复制地址及打开新标签。移动 Button 不透传 href 和 target。扫码输入为保持连续读码、光标和硬件键盘事件，跨断点保留同一输入节点。
- 总览保留 G2 图表、按可见区加载与跨列金额表。笼架、虚拟网格和扫码画面依赖坐标和持续中的相机流。巡检标准树依赖层级检索。接收差异、检疫结果、逐日结余、系统时延对照允许表格在自身范围滚动。助手继续使用 Ant Design X 的会话与 X Markdown 渲染，外层接入移动弹层。
- 手机图片采集、预览优先 ImageUploader 和 ImageViewer。数量表保留 HEIC、HEIF、PDF 与原图顺序，即时预览仅对已支持的浏览器格式开放。混合附件、表格导入、单份核销扫描件、需保留剪贴板与来源顺序的识别任务沿用原字节处理及上传协议。勿重编码原件或把鉴权地址发送给外部预览服务。
- 结算预览保留同源打印版。单独导出、单项资料与 ZIP 中的同一 PDF 继续复用相同的数据快照和导出链。打印由浏览器与系统提供。若设备无法预览或打印，先下载文件再交给系统阅读器。相机需要安全上下文与本机授权，保留手工输入入口。
- 验证入口、隔离数据、未实测设备与证据边界见[验证记录](../analysis/2026-12-12-mobile-validation.md)。
