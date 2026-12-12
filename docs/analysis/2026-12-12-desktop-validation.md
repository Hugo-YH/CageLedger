# CageLedger 桌面工作台改造验证

2026-12-12，基线 `f1bfe9ac`，隔离分支 `desktop/antd-workspace-20261212`。见[逐页核查](2026-12-12-desktop-coverage.md)、[工作台维护约定](../contracts/desktop-workspace.md)和[数据一致性](../contracts/write-safety.md)。

## 范围和方法

- 先对照仓库工程约束、[当前入口](../contracts/current-baseline.md)、[性能和移动端历史](../README.md)，再按实际安装版本查阅 Ant Design 的[智能体说明](https://ant.design/docs/react/for-agents-cn.md)、[设计规范](https://ant.design/design.md)、[设计原则](https://ant.design/docs/spec/introduce)、[组件清单](https://ant.design/llms-full.txt)、[主题](https://ant.design/docs/react/customize-theme-cn)和[官方 CLI 技能](https://raw.githubusercontent.com/ant-design/ant-design-cli/main/skills/antd/SKILL.md)。用项目内 CLI 查 Table、Form、Drawer、Menu、Select、Breadcrumb、Result、Skeleton 等组件的 API、语义槽与主题变量。沿用 React 19.2.7、antd 6.7.2 和 antd-mobile 5.43.0，没有升级依赖。
- 先在独立检出上采集改造前数据，再以已保存数量表为试点，从筛选、预览、编辑一路验到保存和重新打开。确认结构后推广至其他模块。并行实施后独立复查筛选范围、版本、角色、密集表格与窄屏截图。主分支、生产站点和生产数据未参与写入。
- Playwright 受管入口只用隔离服务。通过健康接口确认临时 SQLite 标识，经授权 API 和 UI 写入虚构数据，包含 26 份数量表、两个结算流程、长负责人名、纸质附件和不同权限。测试涉及非零金额、未发起、已发起、归档、空结果与迟到响应。万条列表用浏览器拦截分页查询，测客户端渲染和跨页选择，没有为生产数据库估算吞吐。助手的自然语言解析使用测试响应，不接外部模型。
- 保留授权、结算来源、精度、锁定和审计规则。唯一服务端改动在 `server_app/domains/iacuc/sync.py`。负责人首次配置时界面提交空版本，旧逻辑把它当成缺省版本，另一管理员可能覆盖先保存的配置。现在在原写事务中拒绝落后于已保存配置的空版本，返回 409。省略字段的旧客户端继续兼容，不修改表结构。直接核查 SQLite 内容、总变更数和审计条数。
- 使用各自独立的选择状态。跨页全选核对总数、编号唯一性与可见编号，结算保留包含不可选项的原始编号集合。完整结果页可以证明条目已退出，分页缺席本身不足以推断删除。待接收编辑后移除相应勾选。批量失败保留失败记录和重试路径。浏览器不能从单页推断其他页的所有并发修改，提交仍依赖服务端的状态、权限和已有版本校验。
- 复核补充了结算列表的跨页检查。31 项中勾选第一页 10 项后翻页，原页一项退出筛选，范围变为 30 项。在弹窗确认后复核完整结果，取消旧选择并刷新，发起请求为零。见 `useSettlementSelectionCheck.ts`、`desktop-selection-safety.spec.ts` 和 `flow-cross-page-settlement.png`。同页操作不增加额外读取。另页记录存在时，发起、撤回、导出及下载会读取当前筛选结果，每批最多 100 项。读取失败保留勾选，变更筛选或离开则丢弃迟到响应。
- 批量发起继续使用原逐项接口。候选列表没有返回勾选时的完整来源版本，前端核对与逐条写入也不在同一事务内。两者之间发生的并发变更仍需服务端处理。若需把勾选时的明细严格绑定到提交，需单独扩展候选版本和写入契约。本次未增加此类接口或修改财务规则。

## 交互与动效复核

位置相对 `src/react/`，用例相对 `tests/e2e/`。离线包内的 JSON 记录实际事件，截图停在操作后的稳定状态。

| 触发           | 变化与保障                                                                       | 实现入口                                                                                       | 验证路径                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 导航和搜索     | 仅当前位置过渡，工作区不因路径显示而重挂。弹窗和输入中让出快捷键，关闭回到原控件 | `features/shell/DesktopNavigation.tsx`、`src/styles/components.css`                            | `desktop-navigation` 从刷新按钮按 Ctrl+K，Esc 还原，再按 Enter 切换视图。管理员记录到搜索和路径动画结束各 200 ms                 |
| 筛选悬层       | 漏斗键盘打开，选择即生效，Esc 收起并回焦，保留已筛选标记                         | `components/FilterableTableHeader.tsx`                                                         | 同一测试从 IACUC 漏斗输入、Tab、空格和 Esc。开合各 200 ms，减少动效模式无结束动画，数据和焦点不受影响                            |
| 未保存确认     | 保留草稿，继续编辑和放弃离开分开处理，确认框占用焦点                             | `hooks/useUnsavedChanges.ts`、`features/billing/QuantitySheetView.tsx`                         | `desktop-navigation` 及 `desktop-quantity-workspace`。等效 125% 下的记录含 300 ms 对话框和 200 ms 遮罩                           |
| 详情与抽屉     | 保留原生开合，绑定当前记录和请求。旧请求不应重开已关闭的弹层                     | `features/assistant/AssistantDrawer.tsx`、`features/animal-management/InspectionStandards.tsx` | 从搜索栏旁打开助手、查询、查看依据、关闭。巡检标准打开版本侧栏、检索、返回。复现见 `assistant`、`desktop-animal`                 |
| 首次读取及刷新 | 首屏按结构占位，短刷新不闪现，长刷新保留旧内容并提示，失败保留可恢复入口         | `components/ui/ListRefreshStatus.tsx`、`features/dashboard/DashboardSkeleton.tsx`              | `ListRefreshStatus.test.tsx` 比较 150 和 200 ms。见 `desktop-loading-feedback` 的反馈首次失败恢复与单据翻页失败重试              |
| 提交和状态变化 | 待提交禁用、重复按键拦截、已选数过渡和真实分批进度。无逐行入场动画               | `components/ui/CommandBar.tsx`、`features/workflows/components/BillingWorkflowPanel.tsx`       | `desktop-business` 预览无持久化，确认一次，撤回留痕。普通账号拒绝锁定，授权用户取消零写，锁定解锁各一次。核对两份 ZIP 与授权原件 |

## 角色与业务回归

| 身份与场景         | 实际操作与结果                                                                                                                                                                                                       | 主要用例                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 公开访问与登录     | 从主页进入登录，检查键盘聚焦、必填项和失败恢复。公开笼卡成功响应、临时失败和重试使用隔离样本。                                                                                                                       | `login-navigation`、`public-scan`、`scanner-data`                                        |
| 普通房间管理员     | 在授权房间移动笼位并回读版本，确认实际接收日期并到接收列表核实。保存、提交巡检并重开记录。录入带纸质附件的数量表，按单据 ID 读取并解析一页 PDF。技术服务明细回读 60.00 元。                                          | `desktop-extra-room`、`cage-slot-move`、`reception`                                      |
| 管理员             | 上传历史月度台账并核对两个项目金额。修改负责人减免后刷新，旧版本提交被拒绝，审计未重复。登记和关闭巡检异常，回读两次操作的历史。                                                                                     | `desktop-extra-admin`、`settings-inspection-resilience`                                  |
| 数量表经办         | 查询、切页、多选、查看原文、预览编辑、保留附件、确认一次提交并重新打开。纸质照片和按负责人分目录的批量下载分别核对。                                                                                                 | `desktop-quantity-workspace`、`desktop-business`、`mobile-quantity`                      |
| 结算与归档         | 11 笼减免 10 笼，按当月天数 × 450 分复算。预览不落账，确认一次，撤回留痕。两种下载 ZIP 按每个路径和 SHA-256 对照授权的附件与汇总表。匿名下载被拒绝。普通房间管理员不得锁定，授权账号取消时无写入，锁定、解锁各一次。 | `desktop-business`、`settlement-lock-permissions`、`desktop-selection-safety`            |
| 批量操作与失败恢复 | 核对跨页数量、部分失败后的重试范围及筛选变更后勾选清理。检查分页请求失败保留旧行、按钮重复触发保护和迟到的伦理信息无法覆盖新草稿。                                                                                   | `workflow-actions`、`desktop-loading-feedback`、`query-reliability`、`intake-statistics` |

核算与角色测试使用可写临时库。选择范围突变、网络超时、拒绝及极端金额等另用受控响应复现。上表列出主要流程。各页面核查结论、组件和文件见[覆盖表](2026-12-12-desktop-coverage.md)。兼容入口通过现有路径检查，未将其恢复到正式菜单。

## 测量口径与验证边界

- 43 个页面键各有 1440 × 900 的代表截图。每版共 104 个对应样本，包括 4 个公开页、39 个管理员视图、28 个普通房间管理员视图、3 个授权锁定视图和 30 个尺寸及主题样本。以角色、视图键、宽高和主题配对，按原图校验尺寸和摘要。截图比对与人工抽查涵盖主要业务、长文本、工具栏、深色、短窗口和手机断点。未逐像素人工审核所有状态。
- 1093 × 614 为 1366 × 768 在 125% 下的等效布局视口。另测 1152 × 720 配 1.25 倍设备像素比、Chromium 页面缩放 2.5 倍再恢复、390 px 手机、760/768 px 断点及 844 × 390 横屏。真实设备、操作系统和各浏览器的原生缩放菜单未逐项实测。移动端保留 antd-mobile 的日期、月份和房间交互。
- 无障碍检查涵盖键盘快捷键、Tab、Enter、Esc、弹窗关闭后的焦点、强制颜色、减少动效、明暗主题及总览零值计数的 axe 对比度。未覆盖所有读屏器或完整 WCAG 认证。业务测试未访问生产数据、实物摄像头、真实打印机或外部模型。

## 桌面测量

基线为 `f1bfe9ac`。两次都在同一云环境通过受管 Chromium、开发服务、独立临时库和相同虚构数据顺序测量。基线采集批次为 `050156`，改造后为 `060851`。批次均取 2026 年 12 月 12 日 UTC 开始时间。等待条件、网络请求和视口见 `desktopCoverageProbe.ts`。测试含浏览器自动等待与开发模式模块加载耗时，无法用作生产延迟承诺。

| 口径                                   |   改造前 |   改造后 |
| -------------------------------------- | -------: | -------: |
| 管理员总览进入至可用                   | 9,208 ms | 8,235 ms |
| 其余 33 次管理员常规入口切换的中位耗时 |   793 ms |   839 ms |
| 34 个常规入口的 API 请求               |       39 |       38 |
| 其中有局部横向滚动区的页面             |       18 |        9 |
| 20 条/页，打开 IACUC 筛选并等选项可用  |   444 ms |   381 ms |
| 选定编号至收起筛选并只显示命中行       | 1,086 ms |   815 ms |
| 以上两步的 API 请求数                  |        2 |        2 |
| 20 行表格每轮滚动帧间隔 p95 的中位数   |  16.8 ms |  33.4 ms |

总览两次都读 4 个接口。本次工作人员页复用了房间数据，少了一次房间读取。全采集窗口计数从 96 次变为 100 次，还包含新验证的历史结算预览和停用入口返回后的 5 次请求。查看 `coverage-admin.json` 时需考虑随后采样窗口包含上一操作触发的读写。34 个常规入口的请求更可比。技术服务、账户设置等保留独立任务工具栏，数量表编辑操作与条目导航分工。未在 104 个样本中观察到页面或工作区大于 1 px 的横向溢出，未记录 HTTP 5xx。空值、超长项目名和长备注使用原文展开或复制。以 98,765,432.16 元的模拟结算检查千位、精度和单元格溢出。

| 已保存数量表，宽 × 高 | 首屏完整数据行 | 表内水平滚动距离 |
| --------------------- | -------------: | ---------------: |
| 1093 × 614            |          4 → 7 |     501 → 247 px |
| 1280 × 720            |          6 → 9 |      314 → 76 px |
| 1366 × 768            |         7 → 10 |       228 → 0 px |
| 1440 × 900            |         9 → 10 |       154 → 0 px |
| 1920 × 1080           |        10 → 10 |         0 → 0 px |
| 2560 × 1440           |        10 → 10 |         0 → 0 px |

宽表仍需在表内滚动。1440 px 下接收列表水平滚动距离从 812 缩至 678 px，待接收批次从 554 增至 610 px，检疫批次从 0 增至 26 px。后两处优先保留操作和字段的可读宽度，允许按账号收起可选列。大量记录继续分页。模拟万条列表单页显示 100 行时，1366 px 下操作列各有 100 个单元格，滚动后表头顶部与工具栏底部均在 64 px。切换筛选后核对旧选项清空。锁定项仍允许按权限选择导出，编辑按钮禁用。

滚动按 `mobileCoverageProbe.ts` 的公共测量函数执行，预滚一次后每轮 32 帧，取 5 轮。内容变紧凑后 20 行的可滚范围从 690 缩至 464 px。常规切换与本次滚动结果有回退。相同环境早一轮 `052630` 的滚动 p95 中位数为 16.8 ms。另一个独立试点的 10 行列表从 33.4 变为 16.7 ms，首开从 6,206 变为 4,769 ms。两种试验的列表高度、滚动距离不同，不能据此断言整体滚动加快。开发模式、宿主调度和截图跟踪都能造成波动。

## 筛选和滚动复测

重点入口耗时也有增加。管理员按顺序访问时，已保存数量表从 1,447 变为 1,817 ms，结算列表从 953 变为 1,291 ms。下表另用 1440 × 900 的数量表独立测量。复测先跑改造后再跑基线，两次均为打开筛选和应用筛选各 1 个 GET。表格记录原始五轮 p95 和每轮耗时的均值，首轮预滚不参与平均。

| 版本及批次                | 筛选展开 / 生效（ms） | 5 轮帧间隔 p95（ms）         | 32 帧平均总耗时（ms） |
| ------------------------- | --------------------: | ---------------------------- | --------------------: |
| 基线 `050156`             |           444 / 1,086 | 16.8、16.8、16.8、33.4、16.8 |                   560 |
| 全页采集 `060851`         |             381 / 815 | 33.4、33.4、16.7、33.3、49.9 |                   600 |
| 基线复测 `062445`         |             366 / 917 | 33.4、16.8、33.4、16.8、33.4 |                   577 |
| 改造后复测 `062129`       |             530 / 938 | 50.0、33.4、33.4、33.4、50.0 |                   803 |
| 长列表悬停优化后 `063406` |             404 / 963 | 33.4、33.4、33.4、50.1、33.4 |                   843 |

`SavedQuantitySheetTable.tsx` 对不合并单元格的桌面列表关闭 Table 的逐格悬停监听，由 `billing.css` 使用行悬停和既有主题色高亮，固定操作列与普通单元格同色。保留键盘焦点、超过 10 条时的固定表头和横向滚动。另用单页 100 行滚动 5,094 px，优化前后单轮总耗时 700 / 583 ms，p95 为 33.4 / 33.3 ms。两次表头顶部与操作栏底部都在 64 px。20 行复测仍有回退，不能把 100 行的单轮差值推广到其他列表。当前保留原生悬停减少事件处理，未以隐藏固定表头换取采样分数。后续应在目标办公设备的生产构建上跟踪表头滚动处理、合成和绘制耗时。

全页对照统一取 `060851`。末次悬停、跨页核对由单独的用例覆盖，截图主样本并未替换为最后一次复测。离线包的 `before` 和 `after` 下保留 `desktop-performance.json` 与 `repeat-performance.json`。另见 `after/optimized-performance.json` 和 `after/optimized-long-list.json`。

## 构建体积

在同一云环境用相同 Node、锁文件和构建命令生成 `web-dist`。按文件分别以 gzip 6 级压缩并求和，单位 KiB。入口为 HTML 直接引用或预加载的 JS、CSS 去重集合，已包含在全量内。文件总和不代表实际传输量，也未计入 Wiki、字体、图片和地图文件。

| 范围           |    文件数 |          原始大小 |              gzip |
| -------------- | --------: | ----------------: | ----------------: |
| 入口 JS 与 CSS |   38 → 37 | 1,041.0 → 1,044.7 |     306.3 → 306.5 |
| 全部 JS        | 197 → 201 | 4,947.1 → 4,983.5 | 1,639.1 → 1,653.7 |
| 全部 CSS       |   32 → 32 |     396.3 → 400.0 |       66.2 → 66.6 |

未引入新的运行时依赖。页面搜索、列表布局、反馈、草稿保护及跨页核对增加了代码与样式。入口 gzip 增加 0.2 KiB。Vite 仍提示图表分块偏大，两版 `makeChartComp` 都为 1,453,731 字节。本轮保留按需加载和已有图表实现。

## 检查结果

- Chromium 按文件和测试名去重后 115 项通过。全页、角色和尺寸采集见 `060851`，早期失败修复见 `061356`、`062129` 和 `062634`。其中 `062634` 的 27 项含 1440、760 和 390 px 的入口巡检。`063406` 复跑非零结算、附件、锁定、长列表及试点等 7 项。`063742` 再验跨页拦截、完整单页清理、附件和重试等 5 项。首次 Lint 指出数量表保存提示外层的点击处理缺少键盘等效路径，以及测试初始化多余的异步声明。移除二者后，`065310` 复测鼠标保存、Enter 键确认、纸质附件回读、自定义计费等 3 项通过。复跑未重复累加。
- Firefox、WebKit 在 `064004` 各通过 8 项，合计 16 项。包含 1180 与 1440 px 主页、登录与公开扫码，数量表切换主题、动效和窗口高度后的焦点及草稿，手动扫码失败恢复，普通房间管理员越权拦截，巡检处置重试，深色结算横向查列，以及单据跟踪上下文。
- 后端 `053019` 的 27 项通过，覆盖负责人首次设置冲突、业务与审计写入原子性及提交后的缓存失效。
- 前端 `064453` 在 42 份文件中通过 265 项。包含筛选与布局恢复、离开保护、权限、跨页撤回资格变化、全选后新增可结算项、过滤变更中止请求、重复触发、降级和重试。单元环境对伪元素 `getComputedStyle` 有未实现提示，几何、滚动、悬停和动效另用真实浏览器引擎验证。
- `065529` 通过格式、Lint、类型检查、架构、前端生命周期、API、UI 契约、样式归属及 Ant Design 检查。官方 CLI 的 18 项诊断通过，组件检查无弃用、无跳过。架构检查 0 个阻断项、41 条警告，主要涉及文件长度。结算列表组件已达到 480 行上限，后续新增能力应继续拆分职责。离线包 `checks.json` 附具体警告和组件检查结果。应用与 Wiki 均完成构建。
- `npm run benchmark` 在独立临时库使用 10,000 个笼位、100,000 条记录和 40 轮查询。数量表默认列表、深分页、选项读取和默认结算候选的 SQL p95 分别为 0.08、0.70、5.99、0.13 ms。见 `benchmark.json`。此脚本在两个版本完全相同，仅测合成 SQL，未测线上 HTTP 或业务库。未使用生产性能历史推断 UI 改造收益。

## 证据和复测

解压离线包并打开 `index.html`。可按页面、角色、尺寸检索，使用左右键换页，点击图片查看原图。`report.html` 串联页面清单、维护约定和逐项验证结果。按测试文件、名称和浏览器记录最后一次结果，早期部分批次包含失败，修正后只重测相关用例。中断批次、跳过及零用例不计为通过。`cases.json` 含批次和用例，`checks.json` 提供前后端测试文件与质量检查批次，`commits.txt` 含本地提交。截图、原始运行目录、临时库和构建输出均不入库。

以下为主要复测入口，按项目约定在隔离检出中使用 Bash 串行运行。浏览器使用单 worker 和独立临时库。`UI_DESKTOP_CAPTURE` 仅对本轮采集和业务用例开启。基线在独立检出的 `f1bfe9ac` 上复用同一采集脚本及虚构样本，基线不包含新增的验收脚本。

```bash
source scripts/cloud_env.sh
UI_DESKTOP_CAPTURE=1 npm run test:e2e -- tests/e2e/desktop-coverage.spec.ts --no-reuse
UI_DESKTOP_CAPTURE=1 npm run test:e2e -- tests/e2e/desktop-{business,long-list,navigation,quantity-workspace,selection-safety}.spec.ts --no-reuse
UI_DESKTOP_CAPTURE=1 npm run test:e2e -- tests/e2e/desktop-{animal,extra-admin,extra-room}.spec.ts --no-reuse
npm run test:e2e:compat -- tests/e2e/{desktop-compat,settlement-desktop-ux,workflow-actions,settings-inspection-resilience,permissions}.spec.ts --grep '@compat-(desktop-login-(1440|1180)|desktop-draft-theme|desktop-scanner|settlement-columns-1440-dark|workflow-context|inspection-action-retry|room-permissions)' --no-reuse
UI_DESKTOP_CAPTURE=1 npm run test:e2e -- tests/e2e/{desktop-selection-safety,settlement-desktop-ux,desktop-business}.spec.ts --grep 'earlier pages before|selected settlement that|settlement desktop|desktop business verifies both filtered' --no-reuse
UI_DESKTOP_CAPTURE=1 npm run test:e2e -- tests/e2e/{desktop-quantity-workspace,desktop-extra-room,quantity-custom-billing}.spec.ts --grep 'desktop quantity review|records a signed quantity sheet|full-balance custom pricing' --no-reuse
npm run test:python:target -- tests.test_principal_identities tests.test_legacy_write_atomicity tests.test_post_commit_cache_invalidation --no-reuse
npm run verify:quality -- --no-reuse
npm run benchmark
RAYON_NUM_THREADS=2 npm run build
git diff --check f1bfe9ac
```

仅在本地分支验证。未运行正式发布全套验收、镜像构建、签名、推送或生产部署。
