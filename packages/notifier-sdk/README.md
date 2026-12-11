# @rcm/notifier-sdk

独立的 Windows / macOS 原生系统通知 SDK。基于可选依赖 node-notifier，提供组件加载、环境检测、通知发送、通用按钮事件、撤回及资源释放。无需启动 Runtime 或 Server，不依赖 @rcm/protocol。

## 使用

```typescript
import { createNotifier } from '@rcm/notifier-sdk'

const notifier = createNotifier()
await notifier.refresh()

if (notifier.available()) {
  notifier.notify(
    {
      id: 'demo',
      title: '任务完成',
      body: '点击查看详情',
      buttons: [{ id: 'details', label: 'Review' }],
      expiresAt: Date.now() + 60_000,
    },
    (event) => console.log(event),
  )
}
// 不再使用时调用 notifier.dispose()
```

按钮 ID 由调用方定义，ID 与标签在同一通知内必须唯一；Windows 标签不区分大小写，不使用分号或等号，macOS 标签不使用逗号。非法按钮配置直接报错，防止原生回调歧义。通知默认 60 秒到期，可通过 expiresAt 指定。SDK 返回 action、click、dismissed、timeout、unknown 或 error；未知或空回调不能被解释为业务动作。调用方负责业务授权与事件处理。品牌资源、缓存目录及日志接收器通过构造参数注入。

Windows x64 配置品牌后使用 SnoreToast 原生 -install 注册快捷方式与 COM 激活器，检查 AppUserModelID、ToastActivatorCLSID、LocalServer32，并设置该应用的 CustomActivator、DisplayName、IconUri。已有有效注册复用，属于本应用的无效快捷方式修复，注册失败及 32 位旧组件降级为默认身份。macOS 通过品牌配置准备独立签名的辅助应用并注册 LaunchServices。注册验证不保证原生按钮真实回传。原生组件要求 Node.js 22.22.2+（22 系列）、24.15.0+（24 系列）或 26+；不支持的环境仅禁用通知。组件就绪及权限状态不代表真实送达保证。

## 开发测试

```sh
pnpm --filter @rcm/notifier-sdk test
pnpm --filter @rcm/notifier-sdk test:manual
pnpm --filter @rcm/notifier-sdk test:manual --brand
pnpm --filter @rcm/notifier-sdk test:windows
```

自动化测试参与项目 CI。真实交互测试须在 Windows/macOS 本机桌面终端执行，分别确认普通通知、批准/拒绝/查看详情、撤回；`--brand` 注册独立的 SDK 测试应用身份，检查品牌注册状态及中文按钮即时交互，失败不能以默认身份替代。`--brand --identity-only` 仅验证初始化与身份准备，不发送测试通知；`--inspect --app-name "RCM Runtime" --app-id com.aysirui.rcm.runtime` 仅查看指定 Windows 应用注册信息。不进入 CI 或应用生产 API。Windows 底层诊断直接使用 SnoreToast，默认测试默认身份，可附加 `--app-id <AppUserModelID>` 测试指定身份，使用 `--compare-default` 追加默认身份对照。退出码 4 表示按钮点击，只有命名管道中的动作、通知 ID、管道名及预期中文按钮一致才判定通过。手工测试不会连接业务审批。

原生组件可能在 SDK expiresAt 之前结束交互（如 Windows 横幅超时后 node-notifier 关闭命名管道）。交互通知收到明确终止事件后撤回并使旧回调失效；普通通知按原有效期保留。通知中心延迟点击不属于保证能力，不能用延长 SDK 有效期代替原生交互能力。
