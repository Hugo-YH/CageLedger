# 参与 CageLedger 开发

本文提供开发环境、提交和验证入口。云端工作区从 [Codex 云端开发](docs/contracts/cloud-development.md) 开始。核对现役页面和兼容接口时，查阅 [当前实现与兼容边界](docs/contracts/current-baseline.md)。代理工作约束见 [AGENTS.md](AGENTS.md)。

## 环境

- Node.js 22，建议使用 `.nvmrc`：`nvm use`。
- 当前锁文件使用 npm 11.21.1 验证；保留本机其他项目的 npm 时，可用下方固定版本入口。
- Python 3.13，版本文件为 `.python-version`。
- ShellCheck，macOS 使用 `brew install shellcheck` 安装。
- Python 依赖分为运行依赖 `requirements.txt` 和开发依赖 `requirements-dev.txt`。

```bash
npx --yes --package npm@11.21.1 npm ci --strict-peer-deps
python3.13 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
CAGELEDGER_EPHEMERAL_DB=1 npm run dev
```

React 19 的依赖树使用 npm 严格 peer 检查。`antd-mobile` 使用支持 React 19 的 React Spring 10。其 `staged-components` 上游尚未发布 React 19 兼容版，项目通过本地包保留分阶段渲染接口，许可证随源码分发。VitePress 1.x 的 DocSearch 固定到同一主版本中支持 React 19 的 3.9.0。升级上游时，先核查其依赖声明及本项目的移动交互和文档搜索。见 [staged-components 许可证](src/vendor/staged-components/LICENSE)。

开发页面为 `http://localhost:5173`，Vite 将 `/api` 代理到 `http://127.0.0.1:5174`。开发机通过 Tailscale 访问 `100.64.0.2` 上的 Gitea；跨设备联调使用开发机自己的 Tailscale 地址。访问与远端切换步骤见 [本地开发](wiki/本地开发.md)。

Vite开发服务拒绝通过静态文件或raw模块读取本工程的`data/`目录；业务数据通过`/api`访问。`server.fs.deny`同时保留当前Vite默认敏感文件保护，规则使用本工程绝对路径，避免匹配名为Data的父卷。升级Vite时运行`node scripts/run_python.mjs -m unittest discover -s tests -p test_vite_data_boundary.py`，核对新增默认规则和合成HTTP边界；该回归不请求真实数据库或附件。

项目文档和更新记录分别位于 `/docs/`、`/docs/releases/`，开发服务同时启动 VitePress 并代理其页面和热更新连接。使用 `CAGELEDGER_DEV_PORT`、`CAGELEDGER_DEV_API_PORT`、`CAGELEDGER_DOCS_PORT` 启动不同端口的实例时，代理默认跟随实际 API／文档端口；文档预构建缓存按端口隔离，避免测试或另一实例导致文档空白。`CAGELEDGER_API_ORIGIN`、`CAGELEDGER_DOCS_ORIGIN` 可显式覆盖代理目标。

在开发机 `.env` 中用 `CAGELEDGER_DEV_ORIGIN` 登记 Tailscale Serve 提供的 HTTPS 来源，填协议、主机和端口，然后重启 `npm run dev`。同一设置用于 Vite 主机校验与 API 来源校验。已有其他本地代理需要登记额外 API 来源时，可用 `CAGELEDGER_CORS_ALLOWED_ORIGINS`，多个来源用逗号分隔。

检疫报告直接下载 PDF，服务端使用 LibreOffice Writer 转换保留的实验室模板。运行环境需有
`soffice` 或 `libreoffice`；也可在本地 `.env` 配置 `CAGELEDGER_LIBREOFFICE_BIN` 为可执行文件的绝对路径。
容器已安装 Writer 和 Noto CJK 字体；本机应安装宋体、思源宋体或 Noto Serif CJK 字体。
转换使用独立临时配置目录，超时或转换失败时不会出具报告。已有 Word 报告下载时转换为 PDF，原存档不覆盖。

接收管理的合格证PDF上传使用Poppler的`pdfinfo`和`pdftoppm`校验原件、生成首页PNG；本机开发安装`brew install poppler`，生产镜像已包含`poppler-utils`。可用`CAGELEDGER_PDFINFO_BIN`、`CAGELEDGER_PDFTOPPM_BIN`指定可执行文件路径。原件保留全部页面，AI接收全部候选合格证页，明确手机画幅照片可跳过并支持全页重试；PNG、JPEG、WebP原件生成独立预览后按单页识别。页面支持剪贴板读取、粘贴或文件上传，识别仍须人工确认。缺少组件时返回局部503提示，不阻塞接收列表或影响已有数据。

## 分支和提交

- 开发只使用 `main`、`beta`、`rc`。当前版本修复及小功能在同步后的默认分支 `main` 上直接开发、提交和推送；下一大版本开发使用 `beta`，预发布整合使用 `rc`，不另建临时开发分支。完整约定见 [分支策略](docs/contracts/branching.md)。
- 一个提交处理一个可说明的改动组。机械格式化、行为修改和文档更新尽量分开。
- 提交前查看 `git status` 和 `git diff`，保留工作区中已有的其他改动。
- 运行库、构建产物、浏览器报告和本地 Secret 不进入 Git。

## 当前模块与历史实现

`npm run check:frontend-lifecycle` 从生产入口核对业务模块状态；保留清单在 `docs/contracts/frontend-lifecycle.json`。当前工作区未挂载的旧报销四页签与旧预约补充弹窗不能作为现役用户流程；后端兼容 API、导入和历史数据仍按实际调用维护，不直接删除。

## 定位代码和文档

在 [项目结构](wiki/项目结构.md) 中查找页面、服务、测试和工具位置，按改动在 [工程契约索引](docs/contracts/README.md) 中选择适用规则。跨层改动首先核对 [模块边界](docs/contracts/module-boundaries.md)。

用户指南和运维步骤在 `wiki/`，工程约束在 `docs/contracts/`，当前计划见 [开发路线图](docs/ROADMAP.md)。Gitea Wiki 复用仓库源文件与应用文档链接。变更文档导航或页面路径时，按 [文档系统契约](docs/contracts/documentation-system.md) 检查 VitePress 路由并同步 Wiki 入口。

## 格式和 lint

日常对修改文件指定工具和路径，例如 `npx --no-install prettier --check AGENTS.md`。`npm run format:check` 和 `npm run lint` 分别检查全仓格式和静态规则，`npm run typecheck` 做 TypeScript 类型检查。`npm run format` 会批量写入文件，仅在确需全仓格式化时使用。

- Prettier 处理 TS、TSX、CSS、JSON、YAML 和活动 Markdown。
- ESLint 检查 TypeScript、React Hooks、React Refresh 和 JSX 可访问性。
- Stylelint 检查 CSS 标准语法、未知值和重复声明。
- Markdownlint 检查活动文档。
- Ruff 处理 Python 格式、import 和 lint。
- `bash -n` 和 ShellCheck 进入 Mac mini 本地基础质量检查。

`docs/archives/`、`src/vendor/`、`web-dist/`、`dist/` 和 `data/` 保持在批量格式化范围外。

## 验证

按[测试策略](docs/contracts/testing-strategy.md)选择受影响的业务和检查。相关小改集中验证，提交与推送复用仍有效的结果。代理指令与技能的维护见[代理指令维护](docs/contracts/agent-instructions.md)。

- 纯 Markdown 和代理说明检查格式、链接和引用路径。开发中用 `test:target`、`test:related` 或 `test:python:target` 指定文件或模块。最后运行 `git diff --check`。
- 局部 UI 小改核对目标页面。需要在实际构建上验证分批接收时，可用 `npm run verify:browser -- tests/e2e/intake-split-delivery.spec.ts`。省略文件使用任务差异，明确要求全浏览器目录时才加 `--full`。
- 权限、金额、迁移等改动按调用链补齐前端、API、SQLite 和审计验证。结算双渲染、结构性 UI 和性能验证按测试策略执行。

### 云端发布前

先用 `npm run verify:plan` 查看自上一正式版以来的变更、相关用例和扩大范围的原因，再用 `npm run verify:cloud` 隔离执行。本机对应入口为 `npm run verify:affected`。共享文件按调用方选测，计划列出镜像场景及原因。交付时在打包后、打标签前按输出运行 [`verify:image`](docs/contracts/cloud-development.md#arm64-镜像验收)。需要浏览器时默认验证 Chromium 和 WebKit，Firefox 按需追加 `-- --with-firefox`。未覆盖风险的处理见[云端发布按改动验收](docs/contracts/testing-strategy.md#云端发布按改动验收)。

### 其他受管入口

单独检查静态质量用 `npm run verify:quality`。明确要求完整回归时，云端用 `npm run verify:cloud -- --full`，本机用 `npm run verify:full -- --full`。完整回归已包含基础质量、单元、API、共享构建和浏览器阶段，无需逐项再跑。

Mac mini（M4 16GB）固定单组浏览器和单 worker。`check`、`verify:full` 与发布共用跨检出的宿主机锁和内存压力保护。

`npm run dev`、`npm run check`、`npm run test:e2e` 和 Python 质量工具统一解析项目 `.venv`。`CAGELEDGER_PYTHON_BIN` 可覆盖为其他 Python 3.13 可执行文件。

共享 Python 启动入口会先验证3.13，再执行测试、核查或开发任务；显式覆盖不能绕过版本要求。同一Node进程对同一路径只探测一次，避免开发启动重复探测。

Codex 云端负责日常开发、验收、按影响范围的测试和交付任务的软件包构建；代码及产物推送到 Gitea，由 Gitea 托管代码和软件包。Mac mini Runner 仅作可选手动备用。备用 Runner 部署见 [Mac mini Gitea Runner](docs/contracts/macos-gitea-runner.md)，工作流仅手动触发。提交、推送、上传、发布与部署按各自授权执行；构建入口和现有 Mac mini 发布兼容边界见 [云端开发](docs/contracts/cloud-development.md)。

## 可访问性

- 图标按钮提供可访问名称。
- label 与输入控件建立关联，错误信息使用 `aria-invalid` 和描述关系。
- 弹窗进入时移动焦点，支持 Tab 约束和 Escape 关闭，关闭后恢复触发按钮焦点。
- 展开控件提供 `aria-expanded` 和 `aria-controls`。
- toast、加载和错误状态使用合适的 live region。

## 发布

云端交付的命令与顺序见 [云端开发与交付](docs/contracts/cloud-development.md)，签名、续传和 Mac 手动备用见 [发布工程](docs/contracts/release-engineering.md)。正式版本、镜像与生产部署按各自授权执行。
