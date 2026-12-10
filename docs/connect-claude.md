---
title: Claude MCP 接入与使用
description: 在 Claude 聊天客户端添加 RCM 自定义连接器，完成 OAuth 授权，远程读取代码、查看 Git 状态及预览图片；了解 Claude Code CLI 接入方式。
---

# Claude MCP 接入与使用

通过 Claude 自定义连接器接入 Remote Code MCP（RCM）官方在线 MCP Server，可在聊天中访问已授权设备的代码工作区。文件、Git 和命令由目标设备上的 Runtime 执行。

本文已在 Claude Free 聊天客户端验证自定义连接器添加、OAuth 授权、工具加载及图片预览。其他功能和 Claude Code CLI 的实际兼容性以客户端版本及账号权限为准。

## 接入前准备

- 在 [官方控制台](https://rcmconsole.aysirui.com/) 注册或登录 RCM 账号。
- 按 [Runtime 使用指南](./usage.md) 启动 Runtime，连接官方 Server `https://rcm.aysirui.com`，配对设备并授权测试工作区。
- 登录 [Claude](https://claude.ai/)，确认账号可添加自定义连接器。首次使用建议选择不含敏感信息的只读工作区。

## 1. 添加自定义连接器

在 Claude 聊天客户端左侧选择「插件」，切换至「连接器」，点击右上角「添加 → 添加自定义连接器」。

在弹出的表单中填写：

| 配置项     | 填写内容                      |
| ---------- | ----------------------------- |
| 名称       | `rcm` 或 Remote Code MCP      |
| 服务器 URL | `https://rcm.aysirui.com/mcp` |

阅读风险提示，确认信任 RCM 服务后点击「继续」。无需手动填写 OAuth Client ID 或 Client Secret，RCM 支持 OAuth 动态客户端注册。

## 2. 完成 OAuth 授权

Claude 将跳转至 Remote Code MCP 的 OAuth 授权页面。

1. 如需登录，使用与 Runtime 配对时相同的 RCM 账号。
2. 核对请求访问的客户端为 Claude、当前登录账号、授权回调来源为 `https://claude.ai`、授权范围为 `mcp:tools`。
3. 点击「同意授权并继续」，返回 Claude。
4. 在「您的插件」中找到 rcm，打开详情确认连接器显示「已连接」。

OAuth 授权不等于开放整台电脑。实际操作仍受本机工作区授权、五类权限策略限制。

## 3. 确认工具加载成功

在 rcm 插件详情的「概览」中展开连接器，可查看连接器 URL 和工具类别：

| 类别           | 工具示例                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 交互式工具     | `file_preview`                                                                                                                             |
| 常用只读工具   | `device_list`、`workspace_list`、`file_list`、`file_read`、`file_search`、`file_stat`、`git_diff`、`git_log`、`git_status`、`command_list` |
| 常用可修改工具 | `file_write`、`file_delete`、`file_mkdir`、`file_move`、`git_add`、`git_commit`、`command_run`、`task_report_result`                       |

完整 Git 专用工具清单及安全边界参见 [使用指南](./usage#git-专用工具)。

工具数量及分类以客户端实际显示为准。「权限」标签可查看或调整 Claude 侧工具权限，但不能绕过 Runtime 的授权和审批。

## 4. 在 Claude 聊天中使用 RCM

新建聊天，确保 RCM 连接器可用，使用自然语言指定工作区和操作。不需要启动 Claude Code。

### 查看工作区

```text
使用 rcm 工具查看设备列表和工作区列表。
```

### 读取代码与查看 Git 状态

```text
使用 rcm 工具读取 rcm-test 工作区的 README.md，
并查看 Git 状态，不要修改文件。
```

### 预览图片

```text
使用 rcm 工具读取 rcm-test 工作区的 original.png 图片并展示出来。
优先调用 file_preview。
```

已验证 Claude 能在聊天中渲染 RCM 的 MCP Apps 预览卡片，展示图片、文件名、尺寸及文件大小。本次示例为 620 × 613 px 的 PNG 图片（269.8 KiB）。

::: tip 媒体预览与文件读取
展示媒体优先使用 `file_preview`；读取原始二进制文件使用 `file_read` 的 stream 模式，客户端必须实际下载文件。预览卡片能显示图片不代表模型已经获得视觉输入，也不保证能够分析图片内容。
:::

### 修改文件

在 Runtime 将测试工作区的「文件修改」设为「审批执行」。

```text
使用 rcm 读取 rcm-test 工作区的 README.md，
在末尾添加一行“通过 Claude 更新”，
使用原文件 SHA-256 进行版本检查，写入后查看 Git 差异，不要提交。
```

根据 Runtime 提示核对并批准操作。可以在 [官方控制台](https://rcmconsole.aysirui.com/) 中核对操作记录。

## 5. Claude Code CLI 接入

Claude Code 是独立的编码客户端，与前面的 Claude 聊天自定义连接器不同。如果需要从 Claude Code 访问其他设备上的 RCM 工作区，可参考官方 [Claude Code MCP 文档](https://code.claude.com/docs/en/mcp)，使用远程 HTTP 连接：

```bash
claude mcp add --transport http rcm https://rcm.aysirui.com/mcp
claude mcp list
```

启动 Claude Code 后输入 `/mcp`，选择 rcm 并按提示完成 OAuth 授权，再通过自然语言调用 RCM 工具。CLI 接入及媒体预览尚未在 RCM 中完成实测，不应将聊天客户端的预览能力视为 CLI 的既有能力。

## 常见问题

| 现象                 | 处理方式                                                               |
| -------------------- | ---------------------------------------------------------------------- |
| 无法添加连接器       | 检查 Claude 账号权限及官方 MCP 地址是否包含 /mcp。                     |
| OAuth 失败           | 按 [MCP 接入验证](./usage.md#mcp-接入验证) 检查端点与 OAuth 发现信息。 |
| 已连接但工作区为空   | 核对 RCM 授权账号和 Runtime 配对账号，并检查工作区授权。               |
| 工作区存在但操作失败 | 检查 Runtime 在线状态、工作区启用状态及权限策略。                      |
| 图片无法展示         | 确认调用 file_preview，并检查客户端 MCP Apps 支持情况。                |
| 工具列表未更新       | 在连接器详情刷新或重新连接，再新建聊天验证。                           |

更多权限说明见 [工作区权限与数据流向](./workspace-permissions.md)。

[返回 AI 工具接入总览](./connect-clients.md)。
