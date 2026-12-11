# @rcm/notifier-sdk

独立的 Windows / macOS 系统通知 SDK。基于可选依赖 node-notifier 及其随附的原生辅助程序，提供环境检测、应用身份管理、通知发送、通用按钮事件、撤回及资源释放。不依赖 Runtime、Server 或 @rcm/protocol。

## 使用方式

```ts
import { createNotifier } from '@rcm/notifier-sdk'

const notifier = createNotifier()
await notifier.refresh()

if (notifier.available()) {
  notifier.notify(
    {
      id: 'demo',
      title: '任务完成',
      body: '点击查看详情',
      buttons: [{ id: 'details', label: '查看详情' }],
      expiresAt: Date.now() + 60_000,
    },
    (event) => console.log(event),
  )
}
// 不再使用时调用 notifier.dispose()
```

- 按钮 ID 由调用方定义；ID 和标签在同一条通知中必须唯一。Windows 标签不区分大小写且不使用分号或等号，macOS 标签不使用逗号。非法配置直接报错。
- `expiresAt` 是 Unix 毫秒时间戳，默认发送后 60 秒。到期后撤回通知并使旧回调失效；其他平台或降级路径可能提前结束交互。
- SDK 回传 `action`（附带 actionId）、`click`、`dismissed`、`timeout`、`unknown` 或 `error`。未知事件不等于业务动作；业务审批和权限复核由调用方负责。
- `remove(id)` 只撤回当前实例创建的指定通知；`dispose()` 释放本实例通知资源。不会清空其他应用的通知。
- `brand` 可注入应用名称、标识、图标读取函数和缓存目录；`logger` 可注入日志接收器。无品牌配置使用第三方默认身份。

## 平台能力与交互生命周期

| 场景                                     | 实现                                                   | 交互有效期                                |
| ---------------------------------------- | ------------------------------------------------------ | ----------------------------------------- |
| Windows x64 已注册自定义身份、带按钮通知 | 直接使用 node-notifier 随附的 SnoreToast，独立命名管道 | 横幅消失后继续监听至 SDK 到期或终止事件   |
| Windows 默认身份、32 位旧组件            | node-notifier                                          | 受原生进程及回调通道生命周期限制          |
| Windows 普通通知                         | node-notifier                                          | 按 SDK 有效期保留消息，原生显示由系统管理 |
| macOS                                    | node-notifier / terminal-notifier                      | 受原生通知组件及系统限制                  |

Windows x64 配置品牌后使用 SnoreToast 原生 -install 注册快捷方式与 COM 激活器，检查 AppUserModelID、ToastActivatorCLSID、LocalServer32，并设置 CustomActivator、DisplayName、IconUri。有效注册直接复用；属于本应用的无效快捷方式修复；注册失败及 32 位旧组件降级为默认身份。macOS 准备独立签名的辅助应用并注册 LaunchServices，失败时降级。注册验证不等于实际送达或交互成功。

在已注册 Windows x64 身份的交互路径中，横幅超时（timedout）及原始 SnoreToast 进程退出码 3 不终止 SDK 通知。Windows COM 激活可以在之后写入同一命名管道。每次连接独立收集 UTF-16LE 数据并匹配通知 ID、随机管道名称及已声明按钮；不根据 stdout、退出码 4 或空回调推断批准等动作。用户点击、关闭、发送失败、SDK 到期、主动撤回或销毁后及时断开监听并尝试撤回通知。持续监听不延长真实审批有效期，也不保证 Windows 始终保留该通知。SDK 不是 OS 安全沙箱，业务权限校验不可省略。

原生组件要求 Node.js 22.22.2+（22 系列）、24.15.0+（24 系列）或 26+；不支持的环境仅禁用通知。Windows 权限与交互会话检查、macOS 控制台用户检查均不代表实际送达保证。

## 开发测试

### 1. 测试命令总览

以下命令均从仓库根目录执行。真实交互必须在已登录且允许系统通知的本机桌面终端操作；CI 仅运行自动化测试，不模拟用户点击，不连接真实审批队列。

| 命令                                           | 测试层级          | 适用平台        | 用途                                                         |
| ---------------------------------------------- | ----------------- | --------------- | ------------------------------------------------------------ |
| `pnpm --filter @rcm/notifier-sdk test`         | 自动化            | CI / 本地各平台 | 身份、事件解析、管道生命周期、资源清理回归                   |
| `pnpm --filter @rcm/notifier-sdk test:manual`  | 完整 SDK          | Windows / macOS | 默认或品牌身份初始化、送达、三个中文按钮、撤回；可选延迟交互 |
| `pnpm --filter @rcm/notifier-sdk test:windows` | SnoreToast 原生层 | Windows         | 独立验证原生退出状态、命名管道及按钮数据，不经过 SDK 适配器  |

### 2. 自动化测试：test

```sh
pnpm --filter @rcm/notifier-sdk test
pnpm --filter @rcm/notifier-sdk test --runTestsByPath test/windows-interaction.test.ts
pnpm --filter @rcm/notifier-sdk test --runTestsByPath test/windows-callback.test.ts
pnpm --filter @rcm/notifier-sdk test -t "横幅超时"
```

`test` 使用 Jest 串行运行全部测试；额外参数由 Jest 解释。`--runTestsByPath` 指定 SDK 包内相对测试路径，`-t` 根据测试名称筛选，`--help` 查看 Jest 所支持的全部参数。专项测试使用模拟原生辅助进程与真实本地 IPC 验证管道生命周期，不在 CI 注册应用、发送通知或执行真实审批。

预期结果为所有测试通过、进程退出码 0。失败时根据 Jest 的具体断言排查；自动化通过不能代替真实 Windows/macOS 交互。

### 3. 完整 SDK 测试：test:manual

```sh
pnpm --filter @rcm/notifier-sdk test:manual --help
```

| 参数                 | 类型及默认值                                              | 用途及组合规则                                                                                          |
| -------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `--help`             | 布尔，默认关闭                                            | 输出参数帮助，不发送通知                                                                                |
| `--brand`            | 布尔，默认关闭                                            | 启用自定义身份；若注册失败则测试失败，不允许以默认身份冒充成功                                          |
| `--identity-only`    | 布尔，默认关闭                                            | 只初始化组件、检查权限及应用身份，不发送测试通知；可与 --brand 组合                                     |
| `--inspect`          | 布尔，默认关闭                                            | 仅 Windows 读取应用注册信息，不注册、不发送；仅可与 --app-name、--app-id 组合                           |
| `--app-name NAME`    | 字符串，默认 Notifier SDK Test                            | 开始菜单快捷方式 / macOS 应用显示名称；须配合 --brand 或 --inspect                                      |
| `--app-id ID`        | 字符串，默认 com.aysirui.notifier-sdk.test                | Windows AppUserModelID 或 macOS Bundle Identifier；须配合 --brand 或 --inspect                          |
| `--icon PATH`        | 字符串，默认内置测试图标                                  | 自定义图标文件，须配合 --brand；相对路径以 SDK 包目录为基准                                             |
| `--directory PATH`   | 字符串，默认用户主目录下 .notifier-sdk-test/notifications | 品牌缓存目录，须配合 --brand；相对路径以 SDK 包目录为基准                                               |
| `--delayed`          | 布尔，默认关闭                                            | 完整测试中额外验证通知中心延迟交互；仅 Windows x64，须配合 --brand，不与 --identity-only/--inspect 组合 |
| `--deadline SECONDS` | 整数，默认 120，范围 35～300 秒                           | 延迟测试单条通知的总有效期，须配合 --delayed；不改变原生横幅显示时间                                    |

#### 3.1 默认身份 / 独立测试品牌

```sh
pnpm --filter @rcm/notifier-sdk test:manual
pnpm --filter @rcm/notifier-sdk test:manual --brand
```

按终端提示确认普通通知送达（输入 y）、依次点击批准、拒绝、查看详情，最后确认撤回。默认测试使用第三方应用身份；--brand 使用独立的测试应用标识，不涉及真实 RCM 审批。

#### 3.2 仅初始化或检查身份

```sh
pnpm --filter @rcm/notifier-sdk test:manual --identity-only
pnpm --filter @rcm/notifier-sdk test:manual --brand --identity-only
pnpm --filter @rcm/notifier-sdk test:manual --inspect --app-name "RCM Runtime" --app-id com.aysirui.rcm.runtime
```

前两条仅初始化 SDK（品牌模式可能创建或修复应用注册）；最后一条仅查询已有注册。检查 shortcutExists、appId、activator、customActivator、target、server、displayName、iconUri 等字段。共享 COM 服务仍存在不代表指定应用身份存在。检查命令成功不意味着身份已注册或按钮可用，需结合输出判断。

#### 3.3 使用真实 RCM 品牌配置（Windows PowerShell）

```powershell
pnpm --filter @rcm/notifier-sdk test:manual --brand --app-name "RCM Runtime" --app-id com.aysirui.rcm.runtime --icon "../../apps/runtime/web/public/logo-square.png" --directory (Join-Path $env:LOCALAPPDATA 'RCM Runtime/Notifications')
```

该命令使用与 Runtime 一致的名称、标识及资源目录，验证实际品牌链路。加入 --identity-only 可只注册不发送；加入 --delayed --deadline 150 可同时验证通知中心交互。其他 shell 请将目录替换为当前用户实际的绝对路径，不混用环境变量语法。指定真实身份可能准备或修复该应用注册信息，但不会发出真实审批。

#### 3.4 完整 SDK 延迟交互

```sh
pnpm --filter @rcm/notifier-sdk test:manual --brand --delayed --deadline 120
```

完成即时按钮测试后，按提示等待至少 30 秒，不点击初始横幅，再从通知中心点击「查看详情」。只有 30 秒之后、有效期内返回 review 动作才通过；点击过早、错误按钮、原生提前终止或到期均失败。然后继续撤回测试。也可组合 3.3 节的真实 RCM 品牌参数，验证生产适配器。

#### 3.5 结果判定

- AVAILABLE 表示组件当前可用；branding: registered 表示应用身份注册验证成功；permission: allowed 表示系统权限允许。这些都不是桌面交互已验证的证据。
- PASS 表示对应步骤通过，全部完成后退出码 0；FAIL 或非零退出码表示至少一项验证失败。
- `notification.windows_banner_timeout` 是已注册 Windows x64 的横幅超时诊断，不表示 SDK 通知到期；只有实际到期或终止事件才结束交互。
- macOS 不运行 --delayed；默认 Windows 身份和 32 位组件不宣称支持延迟回调。

### 4. Windows 原生诊断：test:windows

```sh
pnpm --filter @rcm/notifier-sdk test:windows --help
```

直接启动 node-notifier 随附的 SnoreToast，不通过 SDK 品牌注册、事件映射或业务审批。指定自定义应用身份前必须已完成注册；脚本不修复自定义身份。默认身份测试由 SnoreToast 自身处理默认快捷方式注册。

| 参数                             | 类型及默认值                    | 用途及组合规则                                                                    |
| -------------------------------- | ------------------------------- | --------------------------------------------------------------------------------- |
| `--help`                         | 布尔，默认关闭                  | 打印帮助，不发送通知                                                              |
| `--app-id ID`                    | 字符串，默认省略                | 指定已注册的应用身份；省略使用 SnoreToast 默认身份                                |
| `--compare-default`              | 布尔，默认关闭                  | 指定 --app-id 后追加默认身份对照；不与 --delayed 组合                             |
| `--button approve\|deny\|review` | 字符串，默认 approve            | 预期点击的按钮 ID，分别对应批准、拒绝、查看详情；实际显示全部三个按钮             |
| `--delayed`                      | 布尔，默认关闭                  | 保留管道直至原始进程退出后的延迟事件；仅 Windows x64，须指定已注册自定义 --app-id |
| `--deadline SECONDS`             | 整数，默认 120，范围 35～300 秒 | 仅延迟模式使用，总实验时限；即时模式采用原有 70 秒上限及退出后 8 秒观察窗口       |

#### 4.1 即时按钮及身份对照

```sh
pnpm --filter @rcm/notifier-sdk test:windows
pnpm --filter @rcm/notifier-sdk test:windows --app-id com.aysirui.rcm.runtime
pnpm --filter @rcm/notifier-sdk test:windows --app-id com.aysirui.rcm.runtime --compare-default
pnpm --filter @rcm/notifier-sdk test:windows --app-id com.aysirui.rcm.runtime --button deny
pnpm --filter @rcm/notifier-sdk test:windows --app-id com.aysirui.rcm.runtime --button review
```

按提示在横幅点击指定按钮。即时成功要求原始发送进程退出码为 4，且实际收到完整匹配的 buttonClicked、notificationId、pipe、button。对照模式顺序执行自定义身份及默认身份两项，便于区分注册异常与通用原生问题。

#### 4.2 通知中心延迟激活

```sh
pnpm --filter @rcm/notifier-sdk test:windows --app-id com.aysirui.rcm.runtime --button review --delayed --deadline 120
```

发送后不要点击横幅，等待原始进程超时退出（通常约 25 秒），终端提示仍在监听后，从通知中心点击「查看详情」。每次连接单独记录 UTF-16LE 内容及相对发送时刻的毫秒时间。只有原始进程以 3 退出后收到匹配按钮事件才通过；不要求原始进程再次返回 4。

可以分开在发送后约 30、60、120 秒点击；最后一项将 --deadline 设置为 150 秒，以便留出回调接收时间。达到总时限仍没有匹配动作则 FAIL。结束只撤回本次测试通知。

#### 4.3 如何理解日志

| 字段                         | 含义                                                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------------- |
| helper / helperVersion       | 原生辅助程序路径及版本输出                                                                           |
| exit.code                    | 原始发送进程的退出状态：0 正文点击/正常完成，1 隐藏，2 关闭，3 超时，4 按钮点击，5 文本输入，-1 失败 |
| exit.signal                  | 进程是否被信号终止，正常退出通常为 null                                                              |
| exit.atMs                    | 从实验开始到原始进程退出的毫秒数                                                                     |
| pipeConnections / pipeBytes  | 管道连接次数及接收总字节数                                                                           |
| firstDataAtMs / lastDataAtMs | 首次及最后一次数据到达的相对时间                                                                     |
| rawUtf16LE                   | 收到的原生管道数据；延迟模式可能包含多条事件                                                         |
| events / delayed             | 延迟实验逐连接记录、匹配结果及失败原因                                                               |
| stdout / stderr              | 原生辅助程序标准输出及错误输出，仅用于诊断                                                           |

原生退出码 4 不表示报错，也不能单独证明管道回调成功；原生退出码 3 在延迟实验中是正常的中间状态。最终以 PASS/FAIL、汇总及诊断脚本自己的退出码判断。

### 5. 推荐排查顺序

| 现象                           | 建议执行                                                                 |
| ------------------------------ | ------------------------------------------------------------------------ |
| 组件或身份不可用               | test:manual --brand --identity-only；Windows 可用 --inspect 查看实际注册 |
| 新品牌正常、真实 RCM 身份异常  | 3.3 真实品牌测试，再用 test:windows --app-id 指定同一身份                |
| 即时回调正常、通知中心点击无效 | 4.2 原生延迟实验，再用 3.4 完整 SDK 延迟测试                             |
| 原生回调正常、SDK 回调异常     | 查看 SDK 动作映射、生命周期及有效期日志，运行相关自动化测试              |
| SDK 正常、实际审批异常         | 检查 Runtime 的审批有效期、权限、动作复核及其他渠道是否已处理            |

以上手工测试不执行真实命令或审批。自动化和原生实验成功均不能代替最终产品交互验证。
