# CageLedger

实验动物笼位管理与饲养费核算系统，面向实验动物中心的接收、检疫、入驻、巡检、结算和报销流程。以 IACUC 连接项目、负责人和费用，以 Animal Record ID 保留笼卡实例的持久身份。

[版本与安装包](https://git.cellnucle.us/hugo/cageledger/releases) · [Gitea Wiki](https://git.cellnucle.us/hugo/cageledger/wiki) · [使用手册](wiki/用户操作手册.md) · [参与开发](CONTRIBUTING.md)

## 核心能力

| 模块         | 主要能力                                                                         |
| ------------ | -------------------------------------------------------------------------------- |
| 笼卡管理     | 预约消息本地／AI 识别、待接收批次、笼卡打印、接收确认和二维码查询                |
| 检疫管理     | 检疫批次、寄生虫／ELISA／PCR 检测、样本与附件管理、PDF 报告和整批完成确认        |
| 笼位管理     | 饲养间、笼架、笼位、待进驻任务、动态笼位图和占用历史                             |
| 动物巡检     | 巡检目录、参考图、巡检记录、异常登记、处置和复查                                 |
| 饲养管理     | 数量统计表、用笼趋势、逐日计费、转入转出镜像、自定义收费、按项目负责人合表和减免 |
| 结算管理     | 两类费用独立出单、PDF／Excel、单据跟踪、交回登记、报销单补录与月度汇总           |
| 业务数据助手 | 获授权的账号可查询在养只数、空笼位、待进驻任务和饲养费，并核对来源与定位记录     |
| 帮助与反馈   | 站内反馈、截图与 Markdown、Gitea 处理进展同步、管理员导入历史工单                |
| 系统管理     | IACUC 索引、账号和房间授权、备份恢复、操作日志与运行状态                         |

当前正式饲养费结算来源是数量统计表；技术服务费按明细独立核算。两类费用共用结算列表和单据跟踪，登记后仍未归档，锁定后才显示已归档。动态笼位图计费与旧报销／核销接口仍保留兼容，当前界面没有旧“核销中心”等四页签。维护前先核对 [当前实现与兼容边界](docs/contracts/current-baseline.md)。

预约消息 AI 识别需配置 DeepSeek；未配置时可使用本地识别。反馈先在系统留档，配置 Gitea 凭据后同步工单；处理状态由 Gitea 维护，历史工单由管理员选择导入。

## Docker 运行

后续正式镜像目标为群晖 DS223 的 `linux/arm64`；历史 AMD64 制品保留。容器部署无需安装 Node.js 或 Python。

克隆仓库后，在项目目录复制 `.env.example` 为 `.env`，设置初始管理员用户名和密码，再启动：

```bash
cp .env.example .env
```

```bash
docker run -d --name cageledger --restart unless-stopped \
  --env-file .env \
  -p 5173:5173 \
  -v cageledger-data:/app/data \
  ddns.cellnucle.us:3333/hugo/cageledger:latest
```

`cageledger-data` 保存数据库与附件。正式部署可在发布页选择固定版本号。Compose、群晖 NAS、离线镜像及升级步骤见[部署与运行](wiki/部署与运行.md)。备份范围见[备份与维护](wiki/备份与维护.md)。

## 技术栈

- 前端使用 React 19、TypeScript、Vite、Ant Design、antd-mobile、Ant Design X、TanStack Query 和 TanStack Virtual。助手回答与反馈正文使用 XMarkdown。
- 后端：Python 3.13 标准库 HTTP 服务，领域 service／repository 分层
- 数据库：SQLite，WAL 模式
- 打印与导出：Playwright／Chromium、LibreOffice Writer、Excel
- 文档：VitePress，随应用构建并提供 `/docs/` 入口
- 测试：Vitest、Testing Library、Playwright、Python unittest
- 部署：Docker 多阶段构建、离线包、群晖 NAS

## 本地开发

开发机通过 Tailscale 连接 `100.64.0.2` 上的 Gitea。仓库同步和远程联调见[本地开发](wiki/本地开发.md)，云端的网络、验收与软件包构建见 [Codex 云端开发](docs/contracts/cloud-development.md)。Gitea 托管代码与产物。

要求 Node.js `>=22.12.0 <23` 和 Python 3.13；版本文件分别为 `.nvmrc`、`.python-version`。克隆仓库并进入项目目录后执行：

```bash
npx --yes --package npm@11.21.1 npm ci --strict-peer-deps
python3.13 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
CAGELEDGER_EPHEMERAL_DB=1 npm run dev
```

默认开发地址：

- 项目门户：`http://localhost:5173/`
- 业务工作台：`http://localhost:5173/app`
- 文档与更新记录：`http://localhost:5173/docs/`、`http://localhost:5173/docs/releases/`
- API：`http://127.0.0.1:5174`

开发服务同时启动 Vite、Python API 和 VitePress。端口可通过 `CAGELEDGER_DEV_PORT`、`CAGELEDGER_DEV_API_PORT`、`CAGELEDGER_DOCS_PORT` 调整。

开发和隔离测试首次初始化可使用 `admin / admin123`。生产模式首次创建管理员须显式设置 `CAGELEDGER_ADMIN_USERNAME` 和至少 12 位随机 `CAGELEDGER_ADMIN_PASSWORD`；已有账号不会因修改变量而重置。

本地生成 PDF 需安装 Chromium、LibreOffice Writer 和中文字体，或配置对应可执行文件路径；Docker 镜像已包含运行组件。环境设置、浏览器测试和开发规范见[参与开发](CONTRIBUTING.md)。

## 文档

`wiki/` 是产品文档的源目录。应用 `/docs/` 展示随安装版本提供的文档，Gitea Wiki 链接到应用文档和 `main` 上的源文件。

| 任务           | 入口                                                           |
| -------------- | -------------------------------------------------------------- |
| 操作系统       | [快速开始](wiki/快速开始.md)、[操作手册](wiki/用户操作手册.md) |
| 只读查询       | [业务数据助手](wiki/工作台导航.md#业务数据助手)                |
| 安装和维护     | [运维导航](wiki/运维导航.md)、[安全说明](SECURITY.md)          |
| 修改代码或文档 | [参与开发](CONTRIBUTING.md)、[工程文档索引](docs/README.md)    |
| 查阅计划和版本 | [开发路线图](docs/ROADMAP.md)、[更新日志](wiki/更新日志.md)    |

## 项目地址

- [Gitea 仓库](https://git.cellnucle.us/hugo/cageledger)
- [版本与安装包](https://git.cellnucle.us/hugo/cageledger/releases)
- 正式容器镜像：`ddns.cellnucle.us:3333/hugo/cageledger:<版本号>`，另提供 `latest` 和 `<版本号>-arm64`，历史 AMD64 版本保持不变

## 版权

中山大学中山眼科中心实验动物中心，Apache-2.0。联系邮箱：`info@cellnucle.us`。
