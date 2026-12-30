# Codex 云端开发、构建与 Gitea 交付

Codex 云端负责日常开发、验收、按影响范围的测试和交付任务的软件包构建；代码及产物推送到 Gitea，由 Gitea 托管代码和软件包。Mac mini Runner 仅作可选手动备用，见 [备用配置](macos-gitea-runner.md)。生产目标为群晖 DS223（aarch64），云端后续只交付ARM64 Packages镜像与离线镜像包；离线源码包以后由Gitea本地构建，Codex不再上传，Gitea本地构建另行配置；历史AMD64制品保留。构建、提交、推送、上传、发布环境与生产部署分别按任务授权执行。

## 进入现有检出

```bash
cd /workspace/CageLedger
source scripts/cloud_env.sh
node --version
npm --version
python --version
git status --short
```

使用现有检出；云任务已隔离，不额外创建 worktree 或临时功能分支。平台初始 `work` 仅作为导入分支，核对提交和现有修改后进入 `main`，不重置或丢弃工作区。长期分支继续遵循 [分支策略](branching.md)。

开发网络通过 Tailscale 访问 `100.64.0.2` 上的 Gitea。已加入 Tailnet 的开发机按 [本地开发](../../wiki/本地开发.md) 核对协议、端口及仓库地址。Codex 云端可在环境配置中启用 Tailscale，发布后由新环境的受管代理访问 Tailnet。加入 Tailnet 后仍需配置 Gitea 仓库认证。没有 Tailnet 路由的工作区通过已配置的 HTTPS 认证代理访问同一仓库。

保留平台 GitHub `origin` 供环境仓库恢复。先检查现有的 `gitea` remote，缺少时才添加对应环境的地址。以下是使用 Codex HTTPS 代理的配置和验证命令。

```bash
git remote add gitea https://git.cellnucle.us/hugo/cageledger.git
node scripts/run_python.mjs scripts/gitea_git.py ls-remote gitea HEAD
node scripts/run_python.mjs scripts/gitea_git.py fetch gitea
```

Gitea 是日常代码上游，GitHub `origin` 仅保留为平台导入入口。新任务开始先 fetch 并比较 `gitea/<当前分支>` 与 HEAD；工作区干净且仅落后时可 `git merge --ff-only gitea/<当前分支>`。有本地修改、分叉或未知引用时先分析并保留现场，不重置、不盲目覆盖未跟踪文件。

云端每轮修改完成、相关验证通过后，立即提交并推送到 Gitea 对应开发分支，避免未推送代码仅保存在云端磁盘；这是用户已授权的日常备份步骤。按本轮实际影响选择验证，不因提交和推送升级为全量测试或构建。推送前 fetch 并核对待推送提交，不强推、不夹带他人改动；推送失败保留本地提交并明确说明原因。该约定不自动授权构建、标签、Release、Packages、latest 或生产部署。

网络密钥 `CAGELEDGER_GITEA_TOKEN` 在环境设置中绑定 `git.cellnucle.us`。包装器仅为子进程追加 HTTPS 主机限定认证头，保留平台已有 Git 认证和代理，不将值写进文件或命令参数。Tailnet 直连时使用该入口对应的认证。不要把云端占位符编码成 Basic 凭据、写入 credential store 或用于 HTTP 地址。推送需任务授权，推送前核对远端状态与待推送提交，不强推。

## 工具与依赖

Node 使用 `>=22.12.0 <23`（当前验证 22.23.3），npm 使用 11.21.1，Python 使用 3.13。开发依赖由 `requirements-dev.txt` 安装，其中引用 `requirements.txt` 的依赖范围。生产 Python 依赖由 `requirements-runtime.txt` 锁定。项目 Python 命令自动选择 `.venv`。

```bash
npm ci --no-audit --no-fund
uv venv --python python3.13 --allow-existing .venv
uv pip install --python .venv/bin/python -r requirements-dev.txt
npx playwright install chromium webkit
# 仅在需要额外验证 Firefox 时安装
npx playwright install firefox
```

没有 uv 时可用支持 ensurepip 的 Python 创建 venv 并通过 pip 安装。ShellCheck 由开发依赖提供，激活脚本把 `.venv/bin` 加入 PATH。浏览器使用当前锁定的 Playwright 版本；系统 Chromium 不能替代锁定安装。

Linux 还需浏览器系统库、中文字体、Poppler 与可执行的 LibreOffice Writer。先检查现有能力；有系统安装权限时使用 `npx playwright install-deps` 和发行版包管理器。非 root 云用户不能假定有 sudo；缺失依赖须明确诊断，不能跳过校验来报告通过。开发转换器可用不等同于正式发布转换器已满足供应链信任要求。

云端工作区若已将 WebKit 系统库安装到同级 `tooling/browser-libs`，`npm run test:e2e:compat` 会在系统链接器缺少 GLES 时，用 bubblewrap 为 WebKit 测试进程挂载临时链接器缓存。浏览器通过原有 Playwright 校验后启动，主机系统库和链接器配置由环境管理。

## 开发、验收与测试

```bash
CAGELEDGER_EPHEMERAL_DB=1 npm run dev
```

此命令启动临时数据库、Vite、Python API 和文档服务；关闭时清理本次临时数据。服务默认监听回环地址的 5173/5174/5175 端口。通过 Tailnet 远程访问时，只转发 Vite，并用 `CAGELEDGER_DEV_ORIGIN` 登记浏览器实际来源，见 [Tailscale 联调](../../wiki/本地开发.md#通过-tailscale-联调)。启动前检查端口归属，不终止未知进程，不从生产目录复制凭据或数据库。

测试范围统一遵循 [测试策略](testing-strategy.md)，不重复建立一套云端业务门禁：

```bash
npm run test:target -- src/domain/intake.test.ts
npm run test:python:target -- tests.test_intake_order_identifiers
npm run test:e2e -- tests/e2e/login-navigation.spec.ts
```

Linux 的受管检查使用 cgroup v2 有限内存配额、OOM 事件及 swap 监测，按有效 CPU 配额、近期限流和内存余量调节 Vitest 并发数与独立浏览器组数。具体限制见[测试策略](testing-strategy.md)。定向单元/API 测试只做一次准入，完整和浏览器检查保留稳定观察。日常与交付都按风险选范围；日常 `check` 使用任务差异，`verify:full` 必须显式加 `--full`；所有所需依赖和用例必须实际完成，不能将 dry-run 或单元测试通过描述为浏览器验收。

云端正式发布在确定版本、同步更新记录后，创建标签前执行以下两步。计划涵盖上一个可达正式标签到当前工作区的变化，包括尚未提交的文件。按[选测规则](testing-strategy.md#云端发布按改动验收)核对影响面，特别是动态加载、跨模块写入和权限。输出 `blocked` 时核对 `uncovered`，修复基线或映射后再验收。禁止自动转全量。

```bash
handoff=$(git rev-parse HEAD)
npm run verify:plan
npm run verify:cloud -- --handoff "$handoff"
```

在独立检出中先 fetch，核对交接的完整 SHA，固定该提交后再准备版本与更新记录。上例在计划和执行间沿用同一 SHA。省略 `--handoff` 时，`verify:cloud` 在启动时固定当前 HEAD。正式发布核对 Gitea 的 `main`，分离 HEAD 的检出也按 `main` 核对。其他具名分支按同名远端分支检查，仅用于回归。

云端外层进程在启动时、进入浏览器前、验收结束前及运行期间每 60 秒用 `git ls-remote` 读取分支。传输故障重试一次。提交不符或无法确认时暂停验收，保留已完成且可复核的独立证据。测试进程仍在断网环境中运行。检查不会自动切换、合并或推送提交。远端前移时，先 fetch 并核对新增差异，重新确定候选和累计计划后再运行。预览与日常检查不访问远端。

针对单独的浏览器问题也可指定测试文件，核验共享构建和这些文件中的兼容性场景。

```bash
npm run verify:browser -- tests/e2e/intake-split-delivery.spec.ts tests/e2e/desktop-compat.spec.ts
```

明确需要跑完整浏览器目录时使用 `npm run verify:browser -- --full`。明确需要全量质量和回归时使用 `npm run verify:full -- --full`，其中已经包含共享构建和浏览器回归。它们不创建版本标签、不上传产物。检查失败后保留同级的验证目录和缓存，按[浏览器回归与续跑](testing-strategy.md#浏览器回归与续跑)核对每个引擎中实跑和复用的用例。打包仍复核共享构建凭据。发布前另行执行 ARM64 产物验收。

已备齐依赖、支持 bubblewrap 和用户命名空间的 Linux 云主机，`npm run verify:cloud` 默认按改动验收。明确需要全量时使用 `npm run verify:cloud -- --full`。两种范围都用独立的 PID 和网络命名空间运行，避免逐秒扫描宿主历史进程并阻止测试访问外网。通过独立的 UTS 命名空间将测试主机名固定为 `cageledger-verify`，云主机重启时临时名称变更不再单独导致已通过的组失效。浏览器仍核验内核、架构、工具、渲染设置及构建内容，并核对 Linux 发行版、可用的 Debian 软件包清单、系统和用户字体目录与配置。宿主文件锁、cgroup 资源保护、每组单 worker 以及进程归属和退出检查仍生效。打包及上传继续单独执行。

## 云端受管构建

运行依赖固定在 `runtime-image.lock.json`：包含基础镜像、冻结 Python 依赖和构建片段的指纹，以及 ARM64 运行环境的不可变 OCI 摘要。受管应用构建从这个固定运行环境继续构建，跳过 apt/pip 安装；本地缓存经 SHA256 校验，缺失内容才从 Gitea 以固定小缓冲流式下载；服务支持 Range 时续传，不支持时核对已有前缀并顺序读取完整响应。即使 BuildKit 缓存丢失，也不会静默重新解析一套不同依赖。`requirements-runtime.txt` 固定生产 Python 直接与传递依赖，`requirements.txt` 保留开发约束；修改任一依赖输入都需要显式刷新运行环境。

仅在首次初始化或依赖/安全更新时执行：

```bash
npm run runtime:refresh
# 明确需要重新获取系统软件更新时：
npm run runtime:refresh -- --rebuild
```

刷新入口使用宿主锁和资源保护，验证 Linux ARM64、依赖指纹、全部 OCI 摘要及远端 blob，再发布 `runtime-<内容摘要前16位>-arm64`，最后更新待提交的锁文件；不移动应用版本和 `latest`。失败保留仓库外的构建与上传状态，按同一意图恢复。运行环境镜像和应用镜像共享 Gitea 已存在的同摘要层，不重复上传这些字节；页面显示的完整镜像大小不等于单次增量流量。首次冷缓存仍需要完整下载运行环境。

只有明确要求构建或交付的任务才执行打包；普通开发修改、提交或代码推送仍只做按影响范围的测试，不自动升级为全量或软件包构建。云端执行：

```bash
source scripts/cloud_env.sh
node scripts/run_python.mjs scripts/setup_cloud_builder.py
npm run package:managed
```

`package:managed` 共用宿主锁和资源保护，先执行可复用的 `build:shared`，再串行执行 `package:offline` 与 `package:container`。源码包复用已验证的应用/文档输出，生成 `dist/CageLedger-offline-<version>.tar.gz`；镜像也通过受验证的命名上下文复用同一 `web-dist`，只构建 ARM64 运行时，直接导出 `docker load` 兼容镜像包、加载说明和 SHA256，校验通过后才替换最终产物。打包入口本身不上传，不与受管浏览器或其他重任务重叠。交付时复用同一最终源码状态的有效测试证据，记录确切来源 revision；构建后出现新修改须重新判断测试与产物是否失效，不能将脏工作区产物仅标记成旧 HEAD 的干净构建。

云端打包和运行环境刷新共用专用构建器 `cageledger-cloud-fuse`。初次创建使用固定摘要的官方 BuildKit、现有代理和 CA。脚本检查本地单节点、实际快照驱动和容器镜像，在该容器中按需从 Alpine 签名软件源安装 `fuse-overlayfs`，避免每次复制文件都重写完整运行环境。再次初始化沿用同名构建器及缓存，每次都实际执行无缓存的 ARM64 指令探针。构建器支持 ARM64 不代表宿主 Docker 可直接运行 ARM64 容器。

恢复环境后先重新运行初始化。若构建器的代理或 CA 已过期，可先 `export CAGELEDGER_BUILDX_BUILDER=cageledger-cloud-recovery`，再执行上面的初始化和打包命令，让两步使用同一新名称。缺少 FUSE 支持时可显式选择原有的 `cageledger-cloud`，仍需通过 ARM64 探针。脚本不会自动更换快照驱动、删除旧构建器、切换全局 Docker context、修改宿主 binfmt 或重启未知 daemon。

`cloud_env.sh` 默认设置 `CAGELEDGER_BUILD_CACHE_LIMIT=auto`。打包按最终选中的构建器判断清理范围，导出后只对本地专用的 `cageledger-cloud-fuse`、`cageledger-cloud` 和 `cageledger-cloud-arm64-probe` 执行 12 GB 有界清理，临时名称和 Docker 默认构建器跳过。显式指定正数容量（如 `8GB`）可调整上限，显式空值关闭有界清理。`CAGELEDGER_BUILD_PRUNE=1` 优先请求全清。显式清理非专用构建器会在构建前被拒绝。实际清理前再次核对构建器身份。

可选的 Mac mini 备用构建仅手动触发，使用原生 ARM64 Docker Desktop／Colima context，保留缓存，不套用云端激活脚本和 builder 配置。

Docker 网络构建保持代理与 TLS 验证，使用 BuildKit secret 临时挂载所需 CA；会话证书和凭据不得进入最终镜像。Git/API 站点由 `CAGELEDGER_GITEA_URL` 选择，镜像仓库独立由现有 registry 配置选择，不能用改 Git URL 的方式更改镜像流量路径。

### ARM64 镜像验收

仅在授权交付时使用。完成源码验收、提交、推送及 `package:managed` 后，打标签前执行 `verify:cloud` 打印的命令。它会传入本次 `results.json` 和相同的 `--base`、`--full` 选项。绑定源码验收时，镜像检查在开始及结束时核对干净的本地 `main` 与 Gitea 同一提交。最终提交必须包含已确认的交接提交，完整源码指纹与选测范围仍须匹配。也可单独运行 `npm run verify:image`，按当前提交与上一正式版的差异核验已打好的归档。单独运行不会证明源码阶段已经通过。`release:cloud` 须复核同一归档及绑定的源码验收，不能用独立诊断放行。

| 场景       | 检查内容                                                                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| `core`     | 每次核对归档摘要、平台、版本、构建号和提交，在独立临时库启动服务，检查匿名拒绝、登录、页面、文档、压缩资源及缓存 |
| `monthly`  | 用数量表核对日均、月末、负责人占比、跨设施房间筛选、导出和版本冲突                                               |
| `reports`  | 兼容月报、年报、筛选与导出，和月度笼数场景共用已加载的数量表                                                     |
| `receipts` | 预约分批实收、二维码、剩余数量与版本冲突，和旧报表同时命中时核对接收统计                                         |
| `upload`   | 单张图片上传与内容摘要                                                                                           |

镜像检查使用独立临时 BuildKit 构建器，使用 Alpine 签名软件源补齐 `fuse-overlayfs`，避免每层复制完整文件系统。仅构建器准备阶段需要联网。探针只读挂载，运行时禁用网络和执行缓存，使用宿主锁、内存和磁盘保护，退出时移除本次构建器。每次检查在 `../CageLedger-arm64-smoke-state/` 保存独立计划、日志及退出证据，成功才写入 `result.json`。OCI 文件位于 `../CageLedger-registry-state/<版本>/`，供后续推送按摘要复核复用。失败时检查本次日志，保留历史制品和原有构建器。

## Gitea 托管与发布边界

日常交付以 Gitea Packages 的 ARM64 镜像为准，NAS 保留本地 Docker 层并正常增量拉取。离线镜像整包改为按需上传；离线源码包不由 Codex 上传，Gitea 本地源码包构建另行配置。已有 Release、自动源码入口、历史架构与制品保持原样。

先冻结版本与更新记录，对最终源码完成相关测试、提交推送、同提交构建和新产物冒烟，再创建并推送匹配的不可变附注标签。按以下顺序发布，将 `X.Y.Z` 替换为实际版本。

```bash
npm run publish:registry -- --archive dist/CageLedger-image-X.Y.Z-arm64.tar.gz --state-dir ../CageLedger-registry-state/X.Y.Z
npm run release:cloud -- --registry-state-dir ../CageLedger-registry-state/X.Y.Z --publish
```

确认 Gitea 当前最新正式 Release 为本次版本后，执行正式发布的最后一步。

```bash
npm run publish:registry -- --archive dist/CageLedger-image-X.Y.Z-arm64.tar.gz --state-dir ../CageLedger-registry-state/X.Y.Z --update-latest
```

`publish:registry --update-latest` 核验已发表的同版本 Release，并回读仅含 ARM64 的 `latest` 索引摘要，确认它与版本镜像一致。发布最新正式版的授权默认包含这一步。若 Release 已发表但 `latest` 更新或核验失败，记录已发表的 Release 和待完成项，保留同版本凭据以便续跑此步骤。

`release:cloud` 要求已有源码、标签、归档和 Packages 核验凭据匹配。默认附小型来源与 Registry 摘要 JSON、`PULL.txt` 和下载权限探针。创建和发表前通过远端元数据核验同版本已成功的 Packages 凭据及实时 ARM64 manifest、索引、config 和 blob 身份。将 Packages 的 `--state-dir` 原样传入 Release 的 `--registry-state-dir`。省略时，Release 在仓库外的 `<检出目录名>-registry-state/<版本>` 下查找凭据，区分目录名的大小写。无匹配凭据或远端摘要冲突时停止。生产 NAS 的部署需要单独授权。

明确需要离线交付时使用：

```bash
npm run release:cloud -- --registry-state-dir ../CageLedger-registry-state/X.Y.Z --offline-image --publish
```

此时额外附 ARM64 离线镜像分片、加载说明、SHA256、来源清单和下载重组脚本；不附离线源码包。默认轻量模式和离线模式使用不同的 v2 receipt 身份，不接管旧模式或未知 Release，不给已发布版本追加附件。遗留 `--image-only` 只作兼容，不能代替显式 `--offline-image`，也不能重新启用源码上传。

仅需开发构建的离线附件时，可显式运行 `npm run publish:cloud -- --offline-image`。它要求干净源码、Gitea 分支与 HEAD 一致、归档及来源校验通过，创建所有权明确的 `v<应用版本>-dev.<提交前12位>` 私有草稿，不发布、不移动 `latest`。未指定开关时直接拒绝并指向 Packages 入口，避免日常无意上传大整包。

离线大文件沿用实测可用的不超过 8 MiB 分片（16 MiB 请求曾认证失败，Gitea 单附件上限 100 MiB），每个新附件完整回读 SHA256 一次；身份与完整哈希凭据不变时续传复用，`--audit-remote` 才重读全部附件。分片不能单独解压，附件中的标准库脚本按来源清单重组并校验原始 tar.gz。上传响应的 UUID 地址规范化为同一 Release 的下载地址后才做首次字节校验，避免同一文件的两个地址形式触发重复传输。

私有 Release 在首尾用小探针验证真实匿名下载权限；匿名 API 元数据返回 401 不能代替原始文件权限。Gitea Generic Packages 与私有仓库关联不保证原始下载私有，本环境已实际验证，不使用它承载私有源码。上传状态、所有权随机值及临时 Registry 会话保留在仓库外，不进代码和镜像；失败核对状态后续跑，不重复创建或覆盖。

Git/API 的 `CAGELEDGER_GITEA_TOKEN` 是代理注入绑定，不能在进程里编码成 Basic 密码。Registry 使用绑定 `git.cellnucle.us` 的 `CAGELEDGER_GITEA_REGISTRY_BASIC`，值为用户本地生成的 Base64(`hugo:具有写软件包权限的Token`)，不带 `Basic` 前缀及空格；仅向 HTTPS `/v2/token` 发送 Basic，得到的 Bearer 只驻留内存。不要打印、落盘或重新编码占位符。可选 Mac 构建通过锁定摘要和原有 Docker 凭据取同一运行环境，保持 Docker context、TLS 与认证配置。

软件版本发布、环境配置发布和生产 NAS 部署分别授权；本流程不自动部署 NAS。生产 NAS 的镜像拉取入口为 `ddns.cellnucle.us:3333`。改变云端 API 或 Tailnet Git 地址时，镜像拉取仍按部署配置解析 Registry、认证 realm 和 blob 地址。

`release:local` 作为 Mac mini 受管正式发布入口保留，仍有平台专用转换器信任和完整交付核验。云端和 Mac 默认使用 Chromium 和 WebKit。云端在有 Firefox 兼容需求时加 `--with-firefox`，按实际结果记录各引擎覆盖。已有版本、标签和制品保持不可覆盖；生产部署另行授权。恢复及证据规则见 [发布工程](release-engineering.md)。
