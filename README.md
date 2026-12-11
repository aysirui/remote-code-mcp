<div align="center">
  <img src="apps/website/public/logo-square.png" alt="Remote Code MCP Logo" width="96" />

  <h1>Remote Code MCP</h1>

  <p><strong>让 AI 工具连接你的本地代码</strong></p>
  <p>开源通用 AI MCP 远程编码工具 · 本地执行 · 显式授权 · 支持私有化部署</p>

  <p>
    <a href="https://github.com/aysirui/remote-code-mcp/releases"><img src="https://img.shields.io/github/v/release/aysirui/remote-code-mcp" alt="Release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0--only-blue" alt="License" /></a>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22%2B-339933" alt="Node.js 22+" /></a>
    <a href="https://modelcontextprotocol.io/"><img src="https://img.shields.io/badge/MCP-Streamable%20HTTP-6366f1" alt="MCP Streamable HTTP" /></a>
  </p>

  <p>
    <a href="https://rcm.aysirui.com/">项目官网</a> ·
    <a href="https://rcmconsole.aysirui.com/">官方控制台</a> ·
    <a href="https://rcm.aysirui.com/docs/">在线文档</a> ·
    <a href="https://github.com/aysirui/remote-code-mcp/issues">问题反馈</a>
  </p>
</div>

## 项目介绍

**Remote Code MCP（RCM）** 是面向 AI 客户端的通用远程 MCP Server 服务。通过 Model Context Protocol（MCP），让支持远程 MCP 的 AI 工具访问其他设备上的已授权代码工作区，读取和修改文件、查看 Git 差异、运行本机开发命令。

离开开发电脑后，你仍可通过具备相应能力的 AI 客户端讨论代码、修改项目、运行测试和检查实际结果，无需使用远程桌面，也无需将整个仓库上传到云端。

RCM 不提供自己的 AI 模型，也不接管其他本地 AI 编码助手的会话。模型、对话和用量由所选客户端管理；实际开发操作由代码所在设备上的 Runtime 执行。

> 项目处于早期开发阶段。首次使用请选择不含私密信息的测试工作区，并阅读 [安全说明](SECURITY.md)。不同 AI 客户端的账号权限及工具能力可能存在差异。

## 核心特性

- **跨设备远程编码**：通过兼容的 AI 客户端浏览、搜索、读取和修改本地项目文件。
- **原生开发环境**：复用现有 Git 仓库、依赖和开发工具，在原设备上运行测试、类型检查和构建。
- **Git 协作**：查看状态、历史与未暂存差异，经过审批执行暂存和提交。
- **文件与媒体**：支持文本读写、二进制文件流传输、可信附件写入，以及 MCP Apps 图片、音频和视频预览。
- **工作区授权**：按服务器和工作区独立设置文件读取、文件修改、Git 读取、Git 修改及命令执行权限。
- **多设备管理**：通过 Web Console 管理设备、工作区、OAuth 授权、运行配置及脱敏操作记录。
- **操作通知**：服务端配置相应渠道后，可通过飞书、企业微信或钉钉机器人处理待审批请求、接收安全拦截及 AI 客户端提交的任务最终结果；普通操作结果默认静默。
- **无需本机公网 IP**：Runtime 主动建立出站连接，不需要将本地管理端口暴露到公网。
- **开源可部署**：可直接使用官方在线服务，也可使用 Docker Compose 私有化部署。

## 快速开始

推荐使用官方在线 MCP Server，无需自行部署 Server、Console 或 MySQL。

### 1. 注册账号

前往 [官方控制台](https://rcmconsole.aysirui.com/) 注册或登录。

### 2. 安装并启动 Runtime

在存放代码的设备上准备 Node.js 22+、pnpm 10.15.0 和 Git，然后执行：

```sh
git clone https://github.com/aysirui/remote-code-mcp.git
cd remote-code-mcp
corepack enable
pnpm install --frozen-lockfile
pnpm --filter @rcm/protocol build
pnpm --filter @rcm/runtime build
pnpm --filter @rcm/runtime start
```

在当前 Runtime 终端输入 `o` 并回车打开管理页面（或输入 `l` 获取一次性链接；非交互运行使用启动时的完整 `Local UI:` 链接），在 Runtime 中添加官方 Server，生成配对码并在 Console 确认绑定，再添加一个测试工作区，首次建议保留默认的文件和 Git 读取权限。

### 3. 接入 AI 客户端

| 配置项              | 值                            |
| ------------------- | ----------------------------- |
| Runtime Server 地址 | `https://rcm.aysirui.com`     |
| MCP Server URL      | `https://rcm.aysirui.com/mcp` |
| 传输方式            | Streamable HTTP               |
| 认证方式            | OAuth                         |

在支持自定义远程 MCP 的 AI 客户端中添加上述 MCP 地址，使用同一个 RCM 账号完成 OAuth 授权。

完整操作步骤见 [Runtime 使用指南](docs/usage.md) 和 [AI 工具接入总览](docs/connect-clients.md)。

## AI 客户端接入

| AI 工具   | 接入方式                    | 使用指南                              |
| --------- | --------------------------- | ------------------------------------- |
| ChatGPT   | 网页及桌面端自定义 MCP 插件 | [接入指南](docs/connect-chatgpt.md)   |
| Claude    | 聊天客户端自定义连接器      | [接入指南](docs/connect-claude.md)    |
| 豆包工作  | 桌面端自定义连接器          | [接入指南](docs/connect-doubao.md)    |
| WorkBuddy | 自定义连接器                | [接入指南](docs/connect-workbuddy.md) |

其他支持远程 MCP Streamable HTTP、OAuth 动态客户端注册及 PKCE 的客户端也可尝试接入。具体能力以实际客户端及账号权限为准。

## 使用示例

完成接入后，可以在 AI 对话中直接发起请求，例如：

> 列出我的工作区，读取测试项目中的 README.md，检查当前 Git 状态和未提交的代码变更。

确认只读操作成功后，可根据需要设置文件修改权限，并尝试：

> 修改测试项目的 README.md，查看 Git Diff，然后运行已登记的 test 命令，根据实际测试结果总结修改内容。

需要审批的操作会等待用户确认。AI 客户端可以根据工具返回的实际文件内容、差异和命令输出继续分析与修改。

## 架构设计

```mermaid
flowchart TD
    AI["AI 客户端"] <-->|"MCP / HTTPS / OAuth"| Server["RCM Server"]
    Console["Web Console"] <-->|HTTPS| Server
    Server --- DB[("MySQL")]
    Runtime["本机 Runtime"] <-->|"出站 WebSocket"| Server
    LocalUI["本地管理 UI"] --- Runtime
    Runtime --> Workspace["已授权工作区"]
    Workspace --> File["File"]
    Workspace --> Git["Git"]
    Workspace --> Command["Command"]
```

| 核心组件 | 职责                                                          |
| -------- | ------------------------------------------------------------- |
| Server   | MCP 工具入口、OAuth、设备身份校验、请求路由及脱敏审计         |
| Console  | 账号、设备、工作区快照、AI 客户端授权、运行配置及审批通知管理 |
| Runtime  | 本地工作区授权、权限校验、审批、文件操作、Git 和命令执行      |

Runtime 主动连接 Server，Server 校验身份和工作区归属，Runtime 独立核验本机授权后执行操作。目标设备及 Runtime 必须保持在线。

更多架构与数据流向说明见 [产品概览](docs/index.md) 和 [工作区权限与数据流向](docs/workspace-permissions.md)。

## MCP 工具

| 分类         | 工具                                                                                                                                                                                                                                                                                          | 能力                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| 设备与工作区 | `device_list`、`workspace_list`                                                                                                                                                                                                                                                               | 查询设备和已授权工作区                |
| 文件查询     | `file_list`、`file_stat`、`file_search`                                                                                                                                                                                                                                                       | 浏览目录、查询属性、搜索文本          |
| 文件读取     | `file_read`、`file_preview`                                                                                                                                                                                                                                                                   | 文本读取、原文件下载、媒体预览        |
| 文件修改     | `file_write`、`file_mkdir`、`file_move`、`file_delete`                                                                                                                                                                                                                                        | 写入、创建目录、移动和删除            |
| Git 查询     | `git_status`、`git_log`、`git_diff`、`git_ls_files`、`git_show`、`git_blame`、`git_grep`、`git_branch_list`、`git_tag_list`、`git_rev_parse`、`git_remote_list`、`git_stash_list`                                                                                                             | 结构化查询、敏感路径过滤              |
| Git 写入     | `git_add`、`git_commit`、`git_branch_create`、`git_branch_delete`、`git_switch`、`git_restore`、`git_tag_create`、`git_tag_delete`、`git_stash_push`、`git_stash_apply`、`git_stash_pop`、`git_stash_drop`、`git_merge`、`git_cherry_pick`、`git_revert`、`git_fetch`、`git_pull`、`git_push` | 按 Git 修改权限执行，高风险操作须审批 |
| 开发命令     | `command_list`、`command_run`                                                                                                                                                                                                                                                                 | 查询登记命令、执行登记或临时命令      |

工作区操作使用 `workspaceId` 标识目标，覆盖已有文件需要提供当前 SHA-256 摘要。文本和原文件流传输的默认上限分别为 512 KiB 和 64 MiB，实际限制以有效运行配置和协议约束为准。一次性下载或上传地址本身是传输凭据，无需 OAuth 请求头，不应共享。

详见 [文件读写](docs/usage.md#文件读写)、[命令执行](docs/usage.md#命令执行) 和 [共享工具契约](packages/protocol/src/mcp-tools.ts)。

## 私有化部署

RCM 支持自行部署完整服务，适合需要独立管理账号、数据及服务入口的个人或团队。私有化服务与官方平台的账号、设备及授权相互独立。

| 部署方式         | 适用场景                               |
| ---------------- | -------------------------------------- |
| Docker Compose   | 自有服务器及反向代理                   |
| Dokploy          | 可视化容器部署与域名管理               |
| Traefik          | 已有 Traefik 路由环境                  |
| 本地源码 + ngrok | 临时联调与客户端兼容性验证，不用于生产 |

Docker Compose 部署的基本命令（Linux / macOS）：

```sh
git clone https://github.com/aysirui/remote-code-mcp.git
cd remote-code-mcp
cp docker/.env.example .env
# 编辑 .env，配置域名、数据库密码、APP_SECRET、管理员邮箱及 SMTP
docker compose up -d --build
```

执行前需准备 HTTPS 反向代理及正确的 MCP、OAuth、WebSocket 路由。默认 Compose 不向宿主机发布端口，仅执行上述命令不会自动获得公网访问入口。

完整配置、Windows 操作方法、Traefik 替代编排及上线验证见 [私有化部署指南](docs/deployment.md)。本机开发及临时公网接入见 [本地运行与 ngrok 公网接入](docs/local-development.md)。

## 安全与隐私

- 工作区默认允许文件和 Git 读取。用户可独立设置文件读取、文件修改、Git 读取、Git 修改及命令执行策略。
- 审批执行逐次确认（内置及本机登记命令除外），完全允许自动执行未命中明确限制的操作，明确敏感命令仍须人工审批。明确禁止的命令和超过目录项上限的递归删除直接拒绝。
- 本地工作区绝对路径、文件正文、完整命令参数和 AI 对话不作为 Server / Console 持久化业务数据；Server 可接触转发内容，AI 客户端也可能留存工具结果。
- 命令仅检查明确的安全规则和直接 File/Git 工具边界，未命中规则时按工作区授权执行，不再推断未知程序及项目脚本的安全性。Runtime 命令以所在系统账号权限运行，可能访问工作区外文件和网络。RCM 不是 OS 沙箱，也不是端到端加密方案。
- 请只连接信任的服务器与客户端，不要公开 Runtime 管理端口或含 Token 的本地管理链接。

详细边界、已知限制及漏洞报告方式见 [SECURITY.md](SECURITY.md)。

## 文档

| 文档                                                  | 内容                                     |
| ----------------------------------------------------- | ---------------------------------------- |
| [产品概览](docs/index.md)                             | 产品定位、架构和快速开始                 |
| [Runtime 使用指南](docs/usage.md)                     | 设备配对、工作区、文件、命令及审批       |
| [Console 使用指南](docs/console.md)                   | 设备、授权、运行配置、审批通知和操作记录 |
| [AI 工具接入](docs/connect-clients.md)                | 客户端配置和首次调用验证                 |
| [工作区权限与数据流向](docs/workspace-permissions.md) | 权限控制和数据边界                       |
| [私有化部署](docs/deployment.md)                      | Docker、Dokploy、Traefik 和上线验证      |
| [本地运行](docs/local-development.md)                 | 源码开发及 ngrok 联调                    |
| [许可证说明](docs/licensing.md)                       | 开源许可、版权及分发要求                 |

## 本地开发

项目采用 TypeScript + pnpm Workspace Monorepo。

| 目录                | 技术与职责                                  |
| ------------------- | ------------------------------------------- |
| `apps/server`       | NestJS、Drizzle ORM、MySQL，远程 MCP Server |
| `apps/console`      | Vue 3、Element Plus，在线管理台             |
| `apps/runtime`      | Node.js、Vue 3，本机执行及管理界面          |
| `apps/website`      | Astro，产品官网                             |
| `docs`              | VitePress，在线文档                         |
| `packages/protocol` | Zod、共享工具契约和 RPC 协议                |
| `packages/bot-sdk`  | 消息机器人与卡片交互能力                    |
| `docker`            | 容器构建和部署配置                          |

本地完整环境初始化见 [本地运行指南](docs/local-development.md)。常用开发与检查命令：

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build
```

其中 `pnpm check` 包含 ESLint、TypeScript 和 Prettier 检查；测试和构建独立执行。

## 贡献

欢迎通过 [Issue](https://github.com/aysirui/remote-code-mcp/issues) 反馈问题，通过 Pull Request 提交代码或文档改进。如果 RCM 对你有帮助，也欢迎在 GitHub 为项目点亮 Star。

参与开发前请阅读 [贡献指南](CONTRIBUTING.md) 和 [项目协作规范](AGENTS.md)。安全漏洞请遵循 [私下报告流程](SECURITY.md#报告安全问题)，不要在公开 Issue 中提交密钥、用户源码或漏洞利用细节。

## 许可证

本项目采用 [GNU Affero General Public License v3.0 only（AGPL-3.0-only）](LICENSE)，允许商业使用。分发受许可覆盖的版本时需履行对应源码提供义务；修改本程序并通过网络提供服务时，须按第 13 条向远程交互用户提供该修改版本的对应源码。

Copyright (C) 2026 安阳市思锐科技有限责任公司。

上述公司版权声明适用于公司拥有版权的原创部分；第三方依赖、素材及外部贡献的权利归属和许可声明应予保留。开源许可不转移版权，也不授予冒用公司名称、商标或声称官方背书的权利。

用户通过 RCM 访问的工作区代码，不会仅因使用本工具而自动受 AGPL 约束。许可范围、分叉及 SaaS 场景见 [许可证说明](docs/licensing.md)；完整且具有约束力的条款以 `LICENSE` 为准。在适用法律允许的范围内，本项目按现状提供，不附带任何担保。
