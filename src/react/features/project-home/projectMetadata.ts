import { APP_VERSION } from "../../version";

export const PROJECT_METADATA = {
  name: "CageLedger",
  productName: "实验动物笼位管理与计费系统",
  summary: "实验动物中心可在这里接收动物、安排笼位和记录巡检，再按项目负责人结算费用、跟踪报销进度。",
  version: APP_VERSION,
  organization: "中山大学中山眼科中心 · 实验动物中心",
  repositoryUrl: "https://git.cellnucle.us/hugo/cageledger",
  docsUrl: "/docs/",
  releasesUrl: "https://git.cellnucle.us/hugo/cageledger/releases",
} as const;

export const PROJECT_RESOURCE_LINKS = [
  {
    title: "用户与部署文档",
    description: "查看使用流程、Docker/NAS 部署、按需离线部署和升级说明。",
    href: PROJECT_METADATA.docsUrl,
  },
  {
    title: "版本与部署资源",
    description: "在 Gitea Release 查看版本与镜像拉取指引。镜像由 Packages 分发。",
    href: PROJECT_METADATA.releasesUrl,
  },
  {
    title: "源码与开发规范",
    description: "访问 Gitea 仓库、Issue 与项目开发资料。",
    href: PROJECT_METADATA.repositoryUrl,
  },
] as const;
