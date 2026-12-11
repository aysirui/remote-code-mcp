---
title: Runtime 使用指南
description: 配置和配对 Remote Code MCP Runtime，授权本地工作区、登记开发命令、切换服务器和管理 MCP 客户端的 OAuth 授权。
---

<script setup>
import LocalAuthDiagram from './.vitepress/theme/components/LocalAuthDiagram.vue'
</script>

# Runtime 使用指南

使用 RCM 在线 MCP Server 服务，只需在存放代码的设备上启动 Runtime。先前往 [官方控制台](https://rcmconsole.aysirui.com/) 注册或登录账号。

## 安装并启动 Runtime

本机 Runtime 需要 Node.js 22+、pnpm 10.15.0 和 Git。在终端执行：

::: code-group

```sh [Linux Shell]
git clone https://github.com/aysirui/remote-code-mcp.git
cd remote-code-mcp
corepack enable
pnpm install --frozen-lockfile
pnpm --filter @rcm/protocol build
pnpm --filter @rcm/runtime build
pnpm --filter @rcm/runtime start
```

```powershell [Windows PowerShell]
git clone https://github.com/aysirui/remote-code-mcp.git
cd remote-code-mcp
corepack enable
pnpm install --frozen-lockfile
pnpm --filter @rcm/protocol build
pnpm --filter @rcm/runtime build
pnpm --filter @rcm/runtime start
```

:::

启动后在 Runtime 终端输入 `o` 并回车，打开本地管理页面并按下文配对官方 Server。

首次接入请参考 [AI 工具接入指南](./connect-clients.md)。工作区权限、审批和数据流向参见[工作区权限说明](./workspace-permissions.md)。

## Runtime 配置

Runtime 默认保存配置到 `~/.remote-code-mcp/config.json`。可通过进程环境变量指定 `RUNTIME_DATA_DIR`（私有数据目录）、`RUNTIME_PORT`（默认 18787）及首次配置的 `SERVER_URL`（官方服务填写 `https://rcm.aysirui.com`；首次添加服务器时也可直接在本地界面填写）。Runtime 不自动读取 `.env`，需在启动进程前设置这些变量；已有服务器配置通过本地 UI 管理，不受地址环境变量影响。

### 本地管理 Token

将 `RUNTIME_PORT` 设为 `0` 时，系统会分配空闲端口，Runtime 会在本地管理链接中显示该端口，并按实际监听地址校验 Host 和 Origin。

直接启动 Runtime 即可，不用手动设置 Token。每次启动时，Runtime 都会生成随机的本地管理 Token。交互式终端不再打印长期 Token，而是生成一次性 `Local UI:` 链接（`#launch=...`）。浏览器交换得到当前进程的管理 Token 后清理链接片段，再通过 `Authorization: Bearer` 请求本地管理 API。它不是配对后的设备 Token，也不是 Console 的登录凭据。

回环地址只限制请求来自本机，不能证明请求者有管理权限。没有 Token，能访问该端口的其他本机进程就可能修改工作区授权、批准操作或解除设备绑定。因此，不要分享完整链接或公开本地管理端口。

Token 不写入 Runtime 配置，只对当前进程有效。每次启动重新生成，是为了让以前复制、记录或泄露的链接在重启后失效。重启后，旧标签页若用旧 Token 重连会收到 `401`；请在当前 Runtime 终端输入 `o` 或 `l` 重新进入页面，刷新旧标签页不会更新 Token。已保存的设备绑定与工作区授权不受影响。

### 本地管理认证流程

终端快捷命令与系统通知共用同一个本地启动服务。浏览器先使用短期、一次性凭据访问本地交换接口，再使用当前 Runtime 进程的管理 Token 调用本地 API。

<LocalAuthDiagram />

凭据过期或已使用时，请在 Runtime 终端重新输入 `o` 或 `l`；非交互模式仍使用启动时打印的 `#token=` 链接，不经过一次性凭据交换。此流程仅用于本机管理页面，与设备绑定、远程 MCP OAuth 授权无关。

### 本地终端快捷命令

当前 Runtime 进程在交互式终端运行时，最新日志下方会持续显示 `请输入快捷命令（h 帮助）> `。输入以下命令并按 Enter；新日志到达时自动刷新提示并恢复已输入内容和光标位置，不需要暂停日志。光标样式及闪烁由终端自身设置决定。

| 命令           | 作用                                                        |
| -------------- | ----------------------------------------------------------- |
| `o` / `open`   | 打开默认浏览器的本地管理页面，无需输入 Token                |
| `l` / `link`   | 生成 2 分钟内仅可使用一次的本地管理链接，可复制到其他浏览器 |
| `s` / `status` | 查看 Runtime 版本、连接状态、管理地址及待审批数量           |
| `c` / `clear`  | 清理当前终端屏幕，不删除日志文件                            |
| `h` / `help`   | 查看快捷命令                                                |
| Ctrl+C         | 停止 Runtime（开发监听进程仍在等待时，再按一次可退出）      |

系统通知的「查看详情」与终端打开页面共用本地启动服务，自动打开链接 30 秒有效。链接仅允许使用一次，请勿分享。链接过期、关闭浏览器或切换浏览器时重新输入 `o` 或 `l`，无需重启 Runtime。管理 Token 仍仅存于当前进程与浏览器标签页，不写入 Runtime 配置；重启后所有旧链接和会话失效。

对于不支持 ANSI 的 `TERM=dumb` 终端，只在启动及每次命令提交后显示普通输入提示；输入或输出被重定向、CI 或无交互终端时，不接管标准输入，保留原有启动链接（`#token=...`）作为访问方式；该链接含当前进程的完整管理凭据，应保护相关日志。Linux 自动打开浏览器依赖本机桌面和 `xdg-open`，失败时可使用 `l` 手动打开。

## Runtime 配对

1. 在当前 Runtime 终端输入 `o` 打开[本地管理页面](#本地终端快捷命令)，或使用 `l` 生成链接。
2. 在本地 UI 添加或选择官方 Server，地址填写 `https://rcm.aysirui.com`（不带 `/mcp`）。
3. 点击 **生成配对码**，获得临时配对码。
4. 点击“打开平台授权页面”，在 [官方控制台](https://rcmconsole.aysirui.com/) 使用 RCM 账号登录，输入配对码并确认。
5. 返回本地 UI 点击“我已确认，完成绑定”。
6. 在 [官方控制台](https://rcmconsole.aysirui.com/) 确认设备已绑定并在线。

## 添加工作区

1. 在 Runtime 打开「工作区」页面，确认当前连接的是官方 Server。
2. 点击「添加项目」，通过目录浏览器选择本机测试项目。
3. 确认工作区已授权，并在 Console 的工作区管理中查看同步结果。

## 设置权限

首次授权工作区时，文件读取和 Git 读取默认完全允许，文件修改、Git 修改和命令执行默认禁止。可在 Runtime 分别设置五类权限。

五类权限均支持「禁止」「审批执行」「完全允许」。审批执行逐次确认，完全允许自动执行正常操作，但风险不确定或较高的命令仍须逐次审批；明确禁止的命令和超过安全上限的递归删除直接拒绝。更多细节见 [工作区权限与数据流向](./workspace-permissions.md)。

## 处理审批

当 AI 工具触发需要审批的操作时，打开 Runtime 的审批页面，核对目标工作区、操作及详情，再选择批准或拒绝。批准不代表放开其他操作权限，待审批请求默认五分钟后过期，可在 [Console 运行配置](./console.md#运行配置) 调整。

如果配置了 Console 审批通知渠道，也可以通过机器人卡片处理审批；第一个有效决定生效。参见 [Console 审批通知](./console.md#审批通知渠道)。

## Runtime 审批通知

远程机器人审批以 Runtime 返回的 `approval-closed` 为结算依据，Server 最多等待 5 秒确认；未确认不等于拒绝或批准，仍有效的审批可再次点击。不同 RPC 独立处理，同一审批的在途决定不重复转发。原卡更新失败时，向仍有效的绑定补发结算文字及审批编号。排查时使用 Server 和 Runtime 日志中的 `requestId`、`approvalId` 关联 `approval.notice_received`、`approval.answer_received`、`approval.completed`、`approval.answer_confirmed` 等事件；确认仅表示审批决定，不表示工具执行成功。

在 Runtime 页面点击“开启浏览器通知”，允许后新审批会触发系统弹窗；拒绝时可在浏览器站点设置中修改。页面需保持打开并具备有效的本地管理凭据，使用受支持的桌面浏览器和安全来源（回环地址或 HTTPS）。通知仅显示待审批数量，点击后进入审批页，不会自动批准操作。

存在待审批操作时，标签页显示红点和待审批数量，处理完成或请求过期后恢复。支持 Web Locks 的浏览器由一个标签页发送通知，其他标签页更新角标；不支持时通过稳定通知 tag 合并相同审批。页面关闭后不保证继续通知。

## 文件读写

`file_read` 和 `file_write` 使用工作区相对路径。默认的 `encoding: "utf8"` 用于 UTF-8 文本，单文件默认最多 512 KiB。`file_search` 使用 Runtime 随依赖安装的 ripgrep 执行区分大小写的固定文本匹配，单文件默认最多 256 KiB。RCM 先验证候选路径、链接及文件大小，再将已核验的普通文件批量交给搜索引擎；不使用用户或项目的 rg 配置、忽略规则扩大访问范围。只返回经过 UTF-8 校验的匹配行，不要求用户另行安装 rg。开发者可在仓库根目录运行 `pnpm --filter @rcm/runtime run benchmark:search`，使用独立临时测试目录比较同一安全候选范围内的逐文件读取和批量搜索耗时；不作为 CI 性能阈值。

按文件名查找使用 `file_find`，支持 `*`、`?` 通配符、类型和大小写筛选，不读取文件正文。复制普通文本或二进制文件使用 `file_copy`（`from`、`to`），同时要求文件读取与写入权限，不覆盖目标、不递归复制目录，大小受文件二进制上限约束；复制在本机使用系统原生复制能力完成，返回原始字节 SHA-256，不覆盖已有文件。复制不是原子事务，失败或授权失效时清理本次创建的目标。

大小未知时，先用 `file_stat` 获取目标类型和文件字节数。它只查询属性。文本格式错误返回 `INVALID_UTF8`，读取超限返回 `FILE_TOO_LARGE`，卡片无法预览的格式返回 `FILE_PREVIEW_UNSUPPORTED`。

文件或其所在目录不存在时，文件工具返回 `FILE_NOT_FOUND`。写入时，省略 `expectedSha256` 可以在已存在的目录下新建文件；提供摘要的覆盖操作要求目标已存在。流式传输在实际 GET 或 PUT 时检查文件，此时若找不到目标或目录，HTTP 返回 `404` 和 `FILE_NOT_FOUND`。

通过 HTTP 下载图片、PDF、Office 或其他原文件时，用以下参数调用 `file_read`：

```json
{ "workspaceId": "工作区 ID", "path": "public/logo.png", "encoding": "stream" }
```

工具返回 `url`、`method` 和 `expiresAt`。在 expiresAt 标明的期限内（默认 5 分钟）直接向该地址发出 GET 请求，无需 Bearer Token。地址本身是单文件、单次下载凭据，请勿共享。Server 在领取时复查签发下载地址的 OAuth 授权和工作区权限，Runtime 按原文件策略执行读取和审批。有 HTTP 下载能力的客户端可领取原始字节，用户也可在浏览器打开地址。HTTP/1.1 中继可在响应末尾提供 `X-Content-SHA256`。如果连接中断或地址已被领取，重新调用工具获取地址。

写入时调用 `file_write`，指定 `encoding: "stream"` 和原文件准确的字节数 `size`。在 expiresAt 标明的期限内（默认 5 分钟）向返回的地址直接 PUT 原始文件字节，`Content-Type` 可使用文件类型（例如 `image/png`）或 `application/octet-stream`。上传地址本身是单次凭据，无需 OAuth 请求头，请勿共享。Server 在领取时复查签发授权和工作区权限。Runtime 确认权限和审批后才消费上传流。以 HTTP 200 返回的 `written: true` 和 SHA-256 确认写入。新建时省略 `expectedSha256`，覆盖时提供当前文件的原始字节 SHA-256。

客户端可用 `file_write` 的 `attachment` 模式保存附件或编辑产物，传入来源分配的附件标识 `file.file_id` 和可获取原文件字节的临时地址 `file.download_url`。Server 按地址下载，`file_id` 用于标识附件。初始地址和各跳转目标都必须属于已配置的可信 HTTPS 源，否则返回 `FILE_ATTACHMENT_URL_DENIED`。链接过期、上游拒绝访问或声明为图片的链接返回网页时，返回 `FILE_ATTACHMENT_DOWNLOAD_FAILED`。新建时指定目的路径，覆盖时还须提供编辑前原文件的 `expectedSha256`。以 `written: true` 确认写入完成。附件源配置见 [私有化部署](./deployment.md)。

在支持 MCP Apps 的客户端中，用 `file_preview` 查看图片、音频和视频。媒体字节提供给预览卡片，模型侧收到预览元数据。默认最多 512 KiB 的媒体直接展示，具体编码由客户端浏览器解码。超过有效预览上限的图片由 Runtime 生成最长边 768 像素的 WebP 缩略图，原图默认限 64 MiB，系统始终限制 4000 万解码像素，卡片支持按需下载原图。缩略图结果的 `size` 和 `sha256` 属于缩略图，`originalSize` 标明原图字节数。大音视频、PDF 和 Office 文件可使用 `file_read stream` 获取原始内容。

自动编辑需要宿主的编辑工具能接收完整原图，并将编辑结果作为文件引用交给 `file_write`。读取时使用 `file_read`，然后编辑并保存实际产物。能否在同一条聊天指令里自动完成文件交接，取决于所用宿主。

## 命令执行

在项目的更多操作菜单选择 **添加自定义命令**，登记命令 ID、显示名称、可执行程序和固定参数。AI 使用 `command_list` 查询可用 ID。`command_run` 的 MCP 参数包含 `workspaceId`，另加以下两种互斥形式之一：

```json
{ "workspaceId": "你的工作区 ID", "command": "build" }
```

```json
{ "workspaceId": "你的工作区 ID", "executable": "pnpm", "args": ["run", "check"] }
```

第一种形式选择内置或自定义命令，参数由 Runtime 固定。第二种形式提交程序及参数，Runtime 根据完整匹配确定命令来源。pnpm 和 Yarn 的内置项目脚本快捷方式以及 npm test 也匹配对应内置任务。Bun 项目脚本使用 run 形式。

命令清单、内置、自定义和临时命令均使用同一个「命令执行」策略。审批执行逐次确认，完全允许自动执行已识别的正常命令，未知或高风险命令仍须逐次审批，禁止模式拒绝所有请求。审批展示实际程序、参数和工作目录，批准仅对本次操作有效。

风险评估区分正常、未知、高风险和明确禁止。直接文件读写、查找、搜索、创建、复制、移动、删除与 Git 操作须使用相应专用工具；普通工具选择错误分别返回 `FILE_TOOL_REQUIRED`、`GIT_TOOL_REQUIRED`，不触发安全告警。直接 Shell、磁盘破坏、权限提升等接口边界仍硬性禁止。解释器直接求值、预加载、依赖安装、发布、系统服务及权限修改等未知或高风险行为须逐次审批。登记命令不豁免高风险或安全禁止规则。已核验的项目预定义清理脚本可使用已声明且已安装的 rimraf 及工作区内字面量路径；直接调用、追加未声明参数、文件重定向不能替代 File 工具。构建、测试、格式化等正常开发任务的文件副作用仍按命令策略执行。

### Git 专用工具

Git 操作独立于通用命令工具。`command_run` 不接受 Git 可执行程序，不提供任意 Git 参数执行接口。读取使用 `gitRead`，修改使用 `gitWrite`；禁止策略优先于审批，审批策略按次确认。创建本地分支和轻量标签遵循工作区策略，其余修改操作即使在完全允许模式下也须人工审批。

| 类别       | 工具                                                                                                                               | 行为与边界                                                   |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 工作区查询 | `git_status`、`git_log`、`git_diff`、`git_ls_files`                                                                                | 状态、历史、差异、跟踪/未跟踪/修改/删除文件清单              |
| 历史查询   | `git_show`、`git_blame`、`git_grep`、`git_rev_parse`                                                                               | 指定提交的安全差异、逐行归属、固定文本搜索、完整提交 ID      |
| 配置诊断   | `git_config_list`                                                                                                                  | 安全化配置键名和拦截状态，不读取配置值，不加载 include       |
| 引用查询   | `git_branch_list`、`git_tag_list`、`git_remote_list`、`git_stash_list`                                                             | 分支、标签、脱敏远程地址和储藏记录                           |
| 本地修改   | `git_add`、`git_commit`、`git_branch_create`、`git_branch_delete`、`git_switch`、`git_restore`、`git_tag_create`、`git_tag_delete` | 不强制删除未合并分支；切换要求干净工作树；恢复默认仅取消暂存 |
| 储藏       | `git_stash_push`、`git_stash_apply`、`git_stash_pop`、`git_stash_drop`                                                             | 仅跟踪文件；应用要求干净工作树，不接受含未跟踪文件的储藏     |
| 集成       | `git_merge`、`git_cherry_pick`、`git_revert`                                                                                       | 仅快进合并、单个非合并提交拣选或撤销；冲突需要本机处理       |
| 远程同步   | `git_fetch`、`git_pull`、`git_push`                                                                                                | 已配置的 HTTPS 远程与指定分支；pull 仅快进，push 禁止强推    |

查询图标资源示例（`git_ls_files`）：

```json
{
  "workspaceId": "已授权工作区 ID",
  "patterns": ["*logo*", "*favicon*", "*.ico", "*.png", "*.icns", "*brand*"],
  "mode": "tracked"
}
```

列表与内容查询返回结构化结果，`complete: false` 表示有安全排除或截断，不应将返回内容视为全部结果。`git_show` 对合并提交按第一父提交生成差异；`git_grep` 和 `git_blame` 默认读取 HEAD 中的内容，而非未提交修改。远程同步不接收 URL 或凭据，不加载全局/系统配置、凭据助手和外部执行器；需要认证的 HTTPS 远程可能无法使用，应由本机用户处理。远程推送审批前检查可达历史路径，但无法保证普通文件正文不含秘密，须确认内容及目的地。Git 工具拒绝外置 Git 元数据、未审核的仓库配置、危险路径；涉及工作树修改时检查普通文件与快照，受现有 Git 文件数、体积、超时和输出上限约束。Git 读取和修改权限不会因通用命令权限而改变。不提供强制切换、硬重置、清理、强推或全局配置修改。

Runtime 在本机根据实际子命令、风险参数、已授权项目的 package.json、已安装依赖的 bin 映射和可执行程序来源分析命令，不仅按工具名或脚本名分类。完全允许模式下，已识别且来源可核验的 TypeScript / Vue 类型检查、ESLint、Prettier、Vite、Jest、Vitest 等常规开发操作可自动执行。Go、Rust、Java、Python、C/C++ 等工具也按已支持的实际开发动作分类；未知工具、特殊参数、显式工作区外路径及无法识别的动作仍需审批。

例如项目已声明并安装 vue-tsc 和 eslint 时，以下命令可按正常风险执行（仍须满足工作区策略）：

```bash
vue-tsc --noEmit
pnpm exec vue-tsc --noEmit
npm exec --no -- eslint src
npx --no-install vue-tsc --noEmit
pnpm --filter @your/app exec vue-tsc --noEmit
```

对于能够解析为单个已安装 Node CLI 的直接调用或简单包装命令，Runtime 使用依赖包真实 bin 入口及固定 Node 可执行文件，不调用可能下载安装依赖的包装器，也不回退到未知同名程序。此方式保留原工具参数和明确子项目目录，使用本机 Runtime 的 Node 版本，不完整复现包管理器特有的运行环境。需要特殊包装参数、多个子项目并行 exec、无法验证的全局 JavaScript 工具、PnP 或工作区外链接依赖时，仍须审批。dlx、未找到本地入口且可能下载软件包的 npx / npm exec 等需要人工确认。

项目脚本使用 Yarn 官方 `@yarnpkg/parsers` 的 Shell 语法树解析能力，按实际 scripts 定义及 pre/post 钩子分析。支持简单命令、引号、&& / || 条件连接、POSIX 下的简单顺序命令、脚本递归、明确的 Monorepo 包名或相对目录选择器及单层工作区目录通配。已安装的 cross-env 包装器及明确的 NODE_ENV 等常规字面量环境变量可按内部命令判断；可能改变程序查找或加载行为的环境变量必须审批。管道、重定向、动态变量、子 Shell 等复杂节点在解析后仍须审批，可识别的子命令仍按风险等级评估。解析失败、循环调用、项目定制脚本解释器、复杂过滤表达式及超出分析预算的情况回退审批。Yarn 便携 Shell 语法不等于 CMD 或完整 POSIX Shell，不一致的语法保守处理；项目脚本仍由原包管理器执行，不改写脚本或生命周期行为。直接命令已经使用结构化 argv，TypeScript / Vue 的已知布尔选项使用 Node 官方 parseArgs 识别，避免将 --pretty false 等标量值误判为路径。项目声明的 Node 运行模式及真实依赖 CLI 入口独立于追加参数核验；普通追加测试参数（如 `--silent`、`--bail`、`--runTestsByPath`）按对应工具的参数风险规则分析，不因追加参数而取消整个脚本的信任。调用者不能通过追加参数提供解释器入口或改变加载行为；额外配置覆盖、动态加载、工作区外路径、未识别工具的追加参数及清理目标扩展仍按风险审批或拒绝。分析过程不会执行探测命令。Runtime 只读取有限本地元数据，审批指纹绑定原命令、实际入口、所观察的资源标识和风险结论，执行前重新分析；关键资源变化时原审批失效。

审批通知展示风险原因及规则编号；本地日志记录实际执行入口、参数、目录与风险判断。上述分类基于可信本机开发环境及已授权项目，不是依赖完整性证明或代码安全证明。项目配置、插件、测试、编译脚本和子进程仍可能访问外部文件、网络或执行任意项目代码，常规构建工具也可能按项目配置解析或下载依赖。当前没有 OS 级隔离。[操作通知](./console.md#审批通知渠道)

内置任务支持 pnpm、npm、Yarn 和 Bun，统一使用 `<包管理器>-<任务>` 作为命令 ID（任务中的冒号替换为连字符），执行对应的 `<包管理器> run <任务>`：

| 任务     | pnpm                | npm                | Yarn                | Bun                |
| -------- | ------------------- | ------------------ | ------------------- | ------------------ |
| 类型检查 | `pnpm-typecheck`    | `npm-typecheck`    | `yarn-typecheck`    | `bun-typecheck`    |
| 运行测试 | `pnpm-test`         | `npm-test`         | `yarn-test`         | `bun-test`         |
| 项目构建 | `pnpm-build`        | `npm-build`        | `yarn-build`        | `bun-build`        |
| 代码检查 | `pnpm-lint`         | `npm-lint`         | `yarn-lint`         | `bun-lint`         |
| 格式化   | `pnpm-format`       | `npm-format`       | `yarn-format`       | `bun-format`       |
| 规范修复 | `pnpm-lint-fix`     | `npm-lint-fix`     | `yarn-lint-fix`     | `bun-lint-fix`     |
| 格式检查 | `pnpm-format-check` | `npm-format-check` | `yarn-format-check` | `bun-format-check` |
| 综合检查 | `pnpm-check`        | `npm-check`        | `yarn-check`        | `bun-check`        |

按项目实际使用的包管理器选择命令，本机须已安装对应工具，且项目须定义相应脚本。无前缀 ID（如 `build`、`lint`）默认使用 pnpm，以兼容原有调用；已存在的同名自定义命令仍优先使用其原定义，不允许新增与内置 ID 重名的登记项。不自动安装包管理器、不自动切换执行失败的命令，也不自动添加 `--fix`。同一任务的不同包管理器共用 Console 超时配置。

普通登记命令和临时命令默认执行时限为 60 秒。内置 `build`、`typecheck`、`test`、`lint` 任务各 10 分钟，`format` 为 2 分钟，与包管理器无关。`lint:fix`、`format:check`、`check` 分别复用 lint、format、typecheck 的超时配置。通过 Runtime 本地管理 API 登记自定义命令时可设置 `timeoutMs`（1,000～1,200,000 毫秒），远程请求不能覆盖。执行计时从启动子进程开始，不包含本机审批等待。命令 RPC 默认最多等待 25 分钟 15 秒；其他工具默认等待 5 分钟。运行配置可调整等待预算和内置命令时限，已登记的本机自定义超时仍优先。

Console 将命令无法启动（`COMMAND_START_FAILED`）、非零退出（`COMMAND_EXIT_NONZERO`）、异常终止（`COMMAND_PROCESS_TERMINATED`）和本机执行超时（`COMMAND_TIMEOUT`）记为失败，与 Server 无响应超时（`EXECUTION_TIMEOUT`）分开。审批拒绝和过期分别显示 `APPROVAL_DENIED`、`APPROVAL_EXPIRED`。对于已经启动但未成功完成的命令，MCP 返回 `isError: true`，文本内容为包含 `code`、`requestId`、`command`、`exitCode`、`output` 和 `truncated` 的 JSON。输出默认最多 48 KiB，只返回给发起调用的客户端；进程树清理是尽力措施。

### 任务结果通知

普通自动执行的命令和 Git 操作，无论成功、失败、启动失败、超时或重试，结果均直接返回 AI 客户端并记录必要的操作审计，Bot 不逐条推送。风险审批、安全拦截及人工审批的原卡结算仍独立生效。

AI 客户端可在一项用户任务结束、部分完成、失败或明确中止后调用 `task_report_result`，向当前账号启用的 Bot 渠道发送一次实际结果摘要。无需提前创建任务，无需收集命令 requestId，也无需设备在线或拥有命令执行权限。Server 检查所有工作区均为当前账号有效授权，支持只读及跨工作区的任务。

示例：

```json
{
  "workspaceIds": ["已授权工作区 ID"],
  "title": "修复渠道管理表单",
  "status": "partial",
  "summary": "表单绑定已修复，仍有验收未完成。",
  "completed": ["修复表单绑定及相关回归问题"],
  "checks": [
    { "name": "类型检查", "status": "passed" },
    { "name": "全量测试", "status": "failed", "detail": "存在待修复测试" },
    { "name": "生产构建", "status": "skipped" }
  ],
  "issues": ["尚未完成全量验收，未部署"]
}
```

任务状态为 `success`、`partial`、`failed` 或 `cancelled`，表示用户目标的完成情况，不由命令退出码自动推断。验收状态为 `passed`、`failed` 或 `skipped`；无需验收的分析类任务可省略 checks。报告必须忠实描述实际结果，Bot 明确标记来源为 AI 客户端，并非 Server 独立核验。报告不得包含原始日志、完整源码、凭据及敏感路径。

每次最多 10 个工作区、10 项完成事项、15 项验收及 10 项遗留问题；渲染正文最多 2600 字符。过长报告返回 `TASK_REPORT_TOO_LONG`，应精简而非隐瞒验收结果。单个 Server 实例按账号每 5 分钟最多接收 10 份不同报告，重复提交相同报告返回 `duplicate` 及原投递状态；达到容量或频率限制返回 `TASK_REPORT_RATE_LIMITED`。正文不入库，去重仅在当前实例短期有效。

结果包含 reportId、总体投递状态及各渠道 deliveries。sent 表示渠道接受发送请求，不表示用户已读；partial 表示仅部分渠道确认接受，failed 表示没有确认接受的渠道，no_recipients 表示无可用渠道。单渠道无法确认投递（含 8 秒等待超时）返回 unknown，不自动重试，避免重复消息。设备离线仍可报告；如果 AI 客户端中断而未调用工具，Server 不会自行生成任务报告。

### Runtime 终端日志

命令执行日志记录原始命令、解析后的实际可执行程序及参数、绝对工作目录、风险判断和执行时限。结束时记录退出码、耗时、超时状态及已收集的合并输出（沿用有效配置的输出上限，默认 48 KiB，并标记截断）。启动失败也会记录尝试执行的程序和参数。Server 审计保存脱敏命令摘要、耗时、错误码及可用的退出码，完整命令、工作目录和输出留在本机执行日志，限长输出也会返回发起调用的 MCP 客户端。

Runtime 通过项目内的 `logger.debug()`、`logger.info()`、`logger.error()` 统一输出，业务代码不直接依赖 Pino。调试和运行信息写入标准输出，故障写入标准错误。

启动 Runtime 前设置 `RUNTIME_LOG_LEVEL`：`info`（默认）记录启动、连接与 RPC 结果；`debug` 额外记录本地 API 成功请求、授权、审批、执行与重连；`error` 仅输出故障。交互式终端的首行只显示本地时间、级别和事件；已记录的字段（包括 URL、请求参数、状态、耗时）及异常堆栈在下方缩进展示；管道和重定向中的诊断日志仍为逐行 JSON。日志包含适用的请求 ID、执行阶段、错误码和耗时。`requestId` 对应 Server 审计记录的 `operationId`。已捕获的失败只记录业务上下文、错误消息及可用的系统错误码和路径；显式传入原始异常时才附带完整堆栈。本地 API 失败日志（以及 `debug` 下的成功日志）记录原始请求 URL（含查询字符串）、解析后的查询参数和 JSON 请求体，不记录认证请求头或响应正文。管理链接和私密提醒在本地服务监听成功后单独显示，支持颜色的终端会高亮。

默认情况下，未处理的 Promise 拒绝会记录 `runtime.unhandled_rejection` 和堆栈，但不主动退出；未捕获的同步异常和无法完成初始化的启动失败仍会记录 `runtime.fatal` 后以退出码 1 停止，避免继续使用可能不一致的状态。原始异常只在本地输出，不上传 Server；RPC 错误仍使用公开错误码，Server/Console 审计仍只保存脱敏元数据。异常文本和请求参数可能含绝对路径、配对凭据或其他私密信息，分享前请检查；不要分享含本机会话令牌的管理链接。

## Runtime 多服务器配置

Runtime 可以保存多个服务器配置，同一时间连接一个服务器。每台服务器分别保存名称、地址、设备 ID、配对凭据、工作区授权和写入策略。添加后在对应平台配对一次，之后切换、暂停和重启均保留绑定；切回已有服务器不会重新创建设备。相同服务器地址重复添加时会复用原配置。

本地目录与命令定义只登记一次，但服务器不会自动获得已有目录的访问权限。在“工作区”页面，先确认当前服务器，再逐项授权；默认允许文件和 Git 读取，五类权限策略按服务器独立设置。切换服务器会取消尚未完成的审批。

Console 操作记录详情会展示已开始执行的 `command_run` 脱敏命令，例如 `pnpm run build`。Runtime 发送前和服务器入库前均按白名单处理：只保留常见程序名、任务和无值开关，程序目录被移除，未知程序、路径、凭据、脚本正文及其他未识别参数显示为 `[已隐藏]`；遇到未知参数后，其余参数一并隐藏。不保存工作目录、命令输出或 AI 对话。历史记录及旧版 Runtime 没有命令摘要。设备配对时可点击配对码旁的复制图标，在平台填写。

“暂停连接”保留配置；“解除绑定”及移除已绑定服务器会先尝试在服务器撤销设备，再清除本地设备凭据。离线时界面另提供“仅清除本地绑定”，该操作不会在远端撤销设备；如使用此入口，还需前往对应 Console 撤销旧设备。

旧版单服务器配置会自动迁移为配置格式版本 2，保留原来的设备身份、工作区 ID 与权限，迁移前保存 `config.v1.backup.json`。软件版本 `0.2.0` 与配置格式版本 `2` 分别维护。已撤销或失效的设备凭据不会自动重新配对。

## OAuth 客户端授权与刷新令牌

- `/oauth/token` 的授权码兑换和刷新成功均返回 HTTP 200（RFC 6749 §5.1），失败返回对应 OAuth 错误状态；`/oauth/register` 注册成功返回 HTTP 201。令牌端点不能沿用 NestJS POST 默认的 201，部分客户端会将其判为刷新失败。

- OAuth 授权关系保存在 `oauth_grants`，与一小时有效期的 Access Token 独立；Console 的“已授权 AI 客户端”不再因 Access Token 过期而隐藏。
- 授权码 + PKCE 成功兑换后返回 `access_token`（3600 秒）和 `refresh_token`（最长 30 天）；支持 `POST /oauth/token` 使用 `grant_type=refresh_token`、`refresh_token` 换取新的 Access Token 和 Refresh Token。公共客户端刷新时 `client_id` 可省略（RFC 6749 §6）；提供时必须与令牌归属一致。刷新不要求携带 `resource` 或 `scope`，签发结果沿用原授权的资源与权限。
- Refresh Token 服务端只保存 SHA-256 摘要，每次刷新原子消费旧令牌并发放新令牌；再次使用已消费令牌视为重放并撤销同一 Token family。过期、撤销或检测到重放后需要重新进行授权。
- 用户可通过 Console 撤销某客户端授权，服务端同时撤销该客户端已有 Access/Refresh Token。授权数据按用户+客户端隔离。
- 服务端在标准输出记录结构化 OAuth 安全事件（不含 code、token、PKCE、Cookie、CSRF、请求体）；拒绝请求会附带 `request_id` 方便定位。发生在反向代理或 WAF 的拦截需要结合对应日志判断。
- 排查刷新失败时，可使用响应头 `X-Request-Id` 关联服务端日志中的 `requestId`，结合时间定位客户端及代理日志。入口 `token.refresh_received` 记录公开客户端 ID 及参数是否存在，不记录令牌、资源或 Scope 参数内容；被代理、WAF 或请求体解析层提前拒绝的请求不会到达此入口，需查看对应层的日志。
- `token.refresh_rotating` 记录旧 `tokenId`、新 `nextTokenId`、`familyId`、`grantId` 及旧令牌到期/消费时间；这些是数据库记录 ID，不是令牌原文或摘要。只有后续同编号的 `token.refreshed` 才表示事务提交成功；`token.refresh_transaction_failed` 表示轮换执行或提交抛出异常，`reason` 只记录白名单中的死锁、锁等待超时、连接中断等驱动错误码，其余统一为 `database_error`，不记录异常正文。
- `token.refresh_rejected` 的 `reason` 区分 `token_not_found`、`client_mismatch`、`grant_not_found`、`user_not_found`、`user_inactive`、`grant_revoked`、`grant_client_mismatch`、`resource_mismatch`、`token_expired` 和 `token_revoked`。`token.refresh_replay_detected` 表示发现已消费令牌；后续同编号的 `token.refresh_replay` 表示撤销事务已提交。
- `token.refresh_response_finished`、`token.refresh_response_closed`、`token.refresh_response_error` 分别表示响应完成写出、完成前连接关闭和响应流错误，附 HTTP 状态、耗时（毫秒）、响应头是否发出及流是否写完。`finished` 仅证明本机 HTTP 层完成写出，不能证明代理已转发或客户端已保存新令牌。若先出现 `token.refreshed`，随后同一 `tokenId` 被重放，需结合这些事件和代理日志区分响应中断、并发刷新与客户端保存失败。
- **无感刷新由客户端发起**：RCM 提供标准 Refresh Token 协议，具备自动刷新实现的 MCP 客户端可自行续期。切换客户端或版本时，请在目标环境验证自动续期行为。
- OAuth 授权验证：授权码兑换得到两种 Token；过期 Access Token 返回 401；刷新成功后新 Access Token 可使用；旧 Refresh Token 再次使用被拒绝；Console 撤销后 Access/Refresh Token 均被拒绝；重复并发刷新不可同时成功。

## 审批通知渠道

飞书、企业微信和钉钉通知渠道的绑定及远程审批操作见 [Console 审批通知](./console.md#审批通知渠道)。

## MCP 接入验证

将官方 MCP Server 地址 `https://rcm.aysirui.com/mcp` 配置到支持 OAuth 的 MCP 客户端，并使用同一平台账号授权。按 [AI 工具接入指南](./connect-clients.md) 完成首次只读调用。遇到连接问题时，可用 MCP Inspector 检查元数据、授权与工具调用；不保证所有客户端版本都能自动刷新令牌。

- `GET /health` 应返回 `{ok:true}`。
- `GET /.well-known/oauth-protected-resource` 和 `GET /.well-known/oauth-authorization-server` 应返回元数据。
- 无 Token 请求 `/mcp` 应返回 401 和 `WWW-Authenticate`。
- 完成 DCR → Authorization Code + PKCE → Token，使用 Bearer Token 调用 `device_list`、`workspace_list`、`file_read` 和 `git_status`。

工具返回文本及 `structuredContent`，并声明输出 Schema；输入输出字段以 [共享协议](https://github.com/aysirui/remote-code-mcp/blob/main/packages/protocol/src/mcp-tools.ts) 为准。

## Runtime 系统通知

Windows 和 macOS 的 Runtime 本地管理页面新增「通知设置」。系统通知由 Runtime 进程发送，浏览器无需保持打开；需要 Runtime 运行在已登录的桌面用户会话中。Windows 系统服务、macOS LaunchDaemon、无桌面 Linux 和容器不能保证展示桌面通知。通知库当前要求 Node.js 22.22.2+（22 系列）、24.15.0+（24 系列）或 26+。原生通知是可选功能，版本要求仅在通知模块中校验；不满足时输出警告、禁用原生通知，Runtime 核心功能及 Bot 不受影响。node-notifier 为可选依赖，升级到受支持版本后需重新安装依赖并重启 Runtime。通知组件加载、初始化或发送失败时显示诊断状态，按退避策略重新检测；可在通知设置中手动重新检测，无需重启。恢复后仅发送新的审批，降级期间保留其他通知渠道。组件就绪不代表系统权限或桌面会话已验证。

本机用户开启系统通知后，可以配置审批提醒、审批结果、安全拦截、AI 任务结果及设备连接异常等事件。普通自动执行命令成功、文件读写和 Git 查询不会逐次通知。提示音、浏览器降级和快捷审批可独立配置。

快捷审批默认关闭。开启后，与 Bot 一样，信息完整、短小且位于工作区根目录的命令（包括高风险及风险不确定、仍须人工确认的命令）、单个明确文件的 Git 暂存、无复杂参数的查询才允许快捷批准；复杂命令、文件变更、删除、Git 提交等应点击「查看并审批」。明确禁止的命令仍会被安全规则拦截，不会进入审批。仅在具体目标可见且开启快捷审批时提供直接拒绝，隐藏、疑似敏感或截断的详情不提供盲目拒绝按钮。关闭通知、通知超时不会自动拒绝或批准。Runtime、Bot 与系统通知共用审批队列，先到的有效决定生效，其他渠道的过期决定无效。点击「查看详情」或「查看并审批」仅打开本机审批页，通过短期一次性启动凭据建立本地管理会话。快捷审批可能受操作系统锁屏通知设置影响，请在可信桌面会话中使用。

Console 的「设备管理 → 通知设置」可控制当前服务器绑定是否接收系统通知；离线修改保存在 Server，重新连接时同步，只有 Runtime 确认后才显示实际生效状态。本机总开关优先，远程不能开启本机快捷审批权限。Bot 仍按账号独立配置。AI 客户端提交最终任务结果后，Server 按任务涉及的设备去重投递；离线设备不补发过期报告。通知被渠道接受不代表横幅实际显示或用户看到，系统通知权限、勿扰模式和系统通知中心设置由操作系统管理。

部署更新 Server 时应应用新增的设备通知配置数据库迁移。首次使用请在 Runtime 中发送测试通知，并在两分钟内选择「已收到通知」或「未收到通知」。系统通知权限与实际送达验证独立：Windows 注册 RCM 应用身份后通过 WinRT 查询通知设置，并检测当前交互会话；macOS 仅检测控制台登录用户，现有通知适配器不支持直接查询该应用的系统授权。检测失败时显示无法确认，不推断为已授权或已拒绝。系统权限明确禁止或当前会话明确不可用时启用已有降级机制，可重新检测或等待自动恢复。测试记录保存在当前 Runtime 进程内，刷新页面或切换浏览器可继续确认，重启后清空；通知发送失败、适配器重新创建或通知关闭会使旧的成功或待确认结果失效。Console 仅展示本机上报的快照。Windows/macOS 的辅助程序名称、按钮展现、通知中心延迟点击及删除行为由实际系统和通知库决定。通知业务动作统一为 approve、deny、review；Windows 原生按钮为 Approve、Deny、Review，macOS 原生按钮使用中文。

### 系统通知应用身份与内容

开启系统通知或主动点击重新检测时，Windows 会尝试使用 node-notifier 自带的 SnoreToast 注册当前用户的 RCM Runtime 开始菜单快捷方式和 AppUserModelID（com.aysirui.rcm.runtime），复用 Runtime Web 现有 Logo 生成透明圆角 PNG 作为顶栏应用身份图标及正文图标；SnoreToast 0.9.1 缺少隐藏正文图标的选项，未传图片时会使用内置 Logo，因此显式指定 RCM 图标，不使用透明占位图；图标版本升级时更新注册信息，保留应用标识和有效快捷方式。Windows 最终显示效果由系统通知布局与图标缓存决定。macOS 会尝试在当前用户 Library/Application Support 下准备带有独立 Bundle Identifier、品牌图标及重新签名的 terminal-notifier 应用副本。两者均不修改系统全局设置或依赖包；品牌初始化失败时使用组件默认身份并在本地诊断中展示，不影响核心功能；在没有活动通知时，可通过重新检测尝试恢复品牌身份。macOS 仍需实际验证系统权限和重新签名后的通知交互。

审批标题使用中文操作名称，命令审批同时区分高风险及风险不确定。默认展示工作区、实际命令、审批原因、工作目录及单次授权范围，其他操作展示有长度限制的目标摘要、文件相对路径和影响范围。Runtime 的「显示审批详情」可显式关闭，已有保存的关闭设置保持不变。不展示文件正文、搜索词、提交说明和绝对工作目录；检测到疑似敏感内容时隐藏摘要，但不保证识别所有秘密。锁屏可能显示通知，可按需关闭详情。快捷批准与摘要展示分别判断：缺少具体参数、隐藏或截断内容的操作不能快捷批准，必须进入本机审批页面。配置变更时尝试撤回旧通知并使旧回调失效。
