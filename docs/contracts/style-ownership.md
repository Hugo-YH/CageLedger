# 样式归属契约

## 目标

每个 UI 组件族的布局、尺寸、定位和响应式规则仅由一个样式文件拥有。Ant Design 提供通用组件基础，业务样式通过 `data-feature` 限定，通用交互通过 `data-ui` 限定。

机器可读清单位于 [`src/styles/style-ownership.json`](../../src/styles/style-ownership.json)。它是样式导入顺序、所有者和迁移状态的唯一来源。

## 固定层级

1. 唯一主题源：`src/theme/visual-system.mjs`；生成共享 Token：`brand-tokens.css`（禁止手工编辑）
2. 应用 Token 与 Ant reset：`tokens.css`、Ant reset、antd-mobile reset
3. 元素基线：`base.css`
4. Shell：`shell.css`
5. 通用组件：`components.css`、`modal.css`
6. Ant 全局边界：`antd-system.css`
7. 业务域：`intake.css`、`billing.css`、`animal-management.css`、`administration.css`、`project-home.css`
8. 打印：仅由打印模板及其专属样式管理

历史兼容文件（`core.css`、`legacy-responsive.css`、`react.css`、`responsive.css`、`apple-ux.css`、`mobile.css`、`ux-foundation.css`）已完成迁移并从导入中删除，不允许重新引入。

滚动条尺寸和滑块裁剪统一由 `tokens.css` 管理：WebKit 滚动条拖动区域为 10px，两侧各留 2px 透明边距，灰色滑块实际为 6px；hover 仅改变颜色，不增加粗细。`components.css` 统一管理 Ant 表格（含弹窗）、数量录入网格和笼位预览的 WebKit 常显滚动行为，页面不再单独覆盖尺寸或常显规则。工作区纵向滚动继续沿用原生细滚动条；不支持 WebKit 滚动条的浏览器保留标准 `thin` 回退。

## 组件边界

| 组件族   | 根标识                        | 唯一所有者       | 允许范围                 |
| -------- | ----------------------------- | ---------------- | ------------------------ |
| 应用壳   | `data-ui="app-shell"`         | `shell.css`      | 侧栏、工作区容器、安全区 |
| 侧栏     | `data-ui="sidebar"`           | `shell.css`      | 桌面导航、移动导航切换   |
| 命令栏   | `data-ui="workspace-toolbar"` | `components.css` | 操作分组、sticky 行为    |
| 表格     | `data-ui="data-table"`        | `components.css` | 容器、横向滚动、分页     |
| 弹窗     | `data-ui="modal"`             | `modal.css`      | 标题、正文、页脚与焦点   |
| 移动导航 | `data-ui="mobile-navigation"` | `shell.css`      | TabBar、Sheet、安全区    |

## 修改流程

1. 使用 `rg` 检索目标 class、`data-ui`、`data-feature` 和媒体查询。
2. 在归属清单中定位唯一所有者，修改该文件。
3. 删除替代规则，禁止以更高选择器追加覆盖。
4. 按 [测试策略](testing-strategy.md) 区分局部小改与结构性改动，集中修改后检查受影响页面；四档视口、computed style 和状态矩阵只在相应范围需要时执行。
5. 样式归属或选择器边界变化时运行 `npm run check:style-ownership`；流程变化时运行对应回归，修改完成后运行 `git diff --check`。不为每次间距、文案或提示位置调整默认启动 Playwright 或完整检查。

## Ant Design 边界

`antd-system.css` 管理 ConfigProvider 对应 Token、全局可访问性修正和必要的 reset 补丁。业务域内的 `.ant-*` 选择器必须由对应的 `data-feature`、`data-ui` 或已登记的浮层根标识限定。样式门禁会阻止未登记的全局 Ant 覆盖；元素基线中的 `:not(.ant-*)` 保护规则不视为 Ant 组件覆盖。

通用响应式字段使用适配层提供的 `data-ui` 标识。需要调整 Ant 组件内部样式时，从当前版本的 `classNames`、`styles` 或组件 Token 配置入口绑定。已移除的 `.ant-select-selector`、`.ant-modal-content`、`.ant-collapse-content` 和 `.ant-collapse-content-box` 由 UI 门禁检查。助手样式统一限定在 `.assistant-drawer`，Ant Design X 语义槽位使用该作用域下的业务类名。
