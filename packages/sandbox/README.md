# @rcm/sandbox

独立本机沙箱公共包。正式 MXC SDK 固定为 1.2.0，仅使用 `@microsoft/mxc-sdk/v1`。Node 22 可加载公共包，但沙箱不可用；MXC 需要 Node 24+，Windows 原生流接口另有版本约束。

```ts
import { sandbox } from '@rcm/sandbox'

const policy = await sandbox.createPolicy({ cwd })
const support = await sandbox.detect()
const check = await sandbox.detect(policy)
const result = await sandbox.run({ executable, args, cwd, policy })
const child = await sandbox.spawn({ executable, args, cwd, policy })
```

## 安全支持范围

- 同一个 MXC 适配器以 SDK 的 process containment 自动匹配 Windows ProcessContainer、macOS Seatbelt 和 Linux Bubblewrap。基础支持检测不是实际隔离验证，不支持的策略和环境拒绝执行，不使用普通子进程替代。
- `filesystem.baseline` 省略或为 `strict` 时要求严格默认拒绝。Linux 要显式列出 SDK 固定基础只读路径；Windows 原生 ACL、macOS 系统权限及全局元数据访问无法由普通白名单完全限制，严格策略明确拒绝。`native` 是调用方显式接受原生基础权限，仍执行配置的显式读写与拒绝规则，不声称全局默认拒绝。默认配置使用 `native`，检测和执行诊断报告基础权限限制。
- Linux 支持完全断网及显式允许出站和 DNS 转发；入站和宿主回环关闭。Windows/macOS 使用原生网络策略，Windows 依据 PSEC 能力拒绝不支持的显式拒绝路径、宿主回环。开启出站须显式允许 DNS，开放宿主回环须同时允许入站。各平台实际网络能力以 SDK 后端为准。
- 授权目录限本机可验证挂载，普通规则拒绝跨授权树或不同权限的硬链接，原生基础权限模式允许显式共享只读规则（见下文）；拒绝设备、套接字、重复挂载和无法验证的路径；规则只接受真实已存在路径。宿主管理员及其他宿主进程属于信任边界，扫描不是对并发恶意宿主修改的防护。
- 环境完全替换，只允许明确的安全变量名；默认不继承 HOME、代理、认证变量。资源限制及违规采集暂不支持。
- MXC V1 wait 只返回退出码和超时标记，主动 kill/abort 单独记录；不从数值退出码猜测外部信号。
- spawn 的调用方应及时消费输出；wait 关闭未由调用方取得的 stdin，dispose 等待终止和清理。run 自动限长收集输出。
- MXC Linux SDK 平台探测结果有进程内缓存，修复宿主依赖后重启 Runtime；每次执行重新验证策略且 SDK 启动时复核依赖。

参考：MXC [v1.2.0](https://github.com/microsoft/mxc/tree/v1.2.0) 的 Node SDK、稳定 containment policy 1.0.0、Bubblewrap / ProcessContainer 后端文档；Codex 的 [permissions.rs](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/permissions.rs) 和 MXC 策略转换测试；Anthropic SRT 的 [配置 Schema](https://github.com/anthropics/sandbox-runtime/blob/main/src/sandbox/sandbox-config.ts) 及配置验证测试。

## 默认策略

```ts
import { sandbox, discoverSharedPaths, discoverToolPaths } from '@rcm/sandbox'

// 候选仅供本机用户审阅，不自动授权。
const candidates = await discoverSharedPaths(projectRoot)
const tools = await discoverToolPaths(projectRoot) // 返回 path、names、default

const policy = await sandbox.createPolicy({
  cwd: projectRoot,
  readPaths: [toolInstallRoot], // 明确授予工具或 SDK 只读权限
  sharedPaths: [sharedResourcePath], // 明确确认可信的共享文件或目录
  writePaths: [cacheDirectory], // 明确授权额外缓存
})
const result = await sandbox.run({ executable, args, cwd: projectRoot, policy })
```

默认工作区可读写，系统基础路径只读；允许出站和 DNS，拒绝入站及宿主回环。默认策略不根据业务项目语言选择工具，而根据本机 PATH 和常见 SDK 安装环境发现 Node、Git、Java、Python、Maven、Gradle、Go、Rust、.NET 等工具，确认安装根目录后生成共享只读规则；无法确认安装树时仅授予已发现的单个常用可执行文件，缺失工具忽略。启用自动发现即信任符合规则的常用工具安装路径，允许其外部硬链接内容，但禁止写入；显式拒绝对象仍受保护。不自动授权整个 PATH、用户目录或外部缓存。工作区内标准安装的共享依赖也默认加入共享只读规则：pnpm 的标准虚拟存储要求项目锁文件、安装元数据及虚拟存储锁文件同时存在；Python/uv/Conda 本地环境要求真实环境标记，仅加入已存在的 site-packages。不会根据硬链接数量自动授权源码，也不会跟随外部目录链接。可用 `includeSharedResources: false` 独立关闭该默认识别。安装标记仅用于识别布局，不证明资源内容可信；仅应在可信项目中使用。可传入 includeTools: false 关闭默认工具授权；protectedPaths 仅用于排除自动发现候选，显式禁止规则仍应由上层设置。工具发现并非签名或完整依赖验证，特殊 SDK、包装脚本、运行库、缓存和环境变量仍需按实际需求明确配置。默认启用 `environment.managedDirectories: true`，自动分配并管理请求私有运行目录，具体见下文。Windows 按允许的 PATHEXT 顺序查找 .exe/.com/.cmd/.bat。批处理仅通过真实系统 cmd.exe 在同一个 MXC 沙箱内运行，关闭 AutoRun 和延迟展开，脚本和解释器都须通过授权检查。为避免参数在 cmd 或包装脚本中重复解释，拒绝控制字符、引号、百分号、Shell 运算符、括号等不安全参数；复杂参数请使用真实可执行入口。其他脚本不自动通过文件关联执行。不自动授权宿主 HOME、认证代理、凭据目录或 Runtime 数据。专用 File/Git RPC 仍使用自身业务授权，不属于通用 Command 沙箱。

公共包内通过 `adapters/types.ts` 定义内部适配器契约，`adapters/index.ts` 解析默认 MXC；`errors.ts` 统一错误，`defaults.ts` 生成默认策略，`resources.ts` 负责共享资源候选发现，`tools.ts` 负责开发工具发现与默认候选规则。生成策略、资源发现和导入模块均不会加载 MXC。只有明确调用 detect/run/spawn 时才检测原生依赖。

## 自动管理运行目录

默认策略使用 `environment.managedDirectories: true`。Windows/macOS 在宿主系统 Temp 内以 mkdtemp 创建独立的 `rcm-sandbox-*` 目录，包含 home、temp 和 Windows 的 profile 子目录，仅为当前请求增加该目录的读写权限；不授权整个系统 Temp。Linux 保留 MXC 自身的私有 /tmp，不额外映射宿主目录。生成策略与 detect 不创建目录。

自动模式下 HOME、TMPDIR、TMP、TEMP、USERPROFILE、LOCALAPPDATA 不允许同时手动设置、继承或排除。Runtime 的命令沙箱始终启用自动目录管理：执行与保存共用策略校验，不接受手动目录变量。独立 Sandbox API 仍支持显式选择目录管理模式。PSEC 仍可能重写 LOCALAPPDATA/TEMP；Windows 在同一个原生隔离环境内使用经过授权的 Runtime Node 引导程序，在启动目标命令前检查并创建实际 TEMP/TMP 路径。路径必须位于本次私有运行目录内，禁止经过目录联接或符号链接；引导程序按原始结构化参数启动目标命令，并传递标准流与退出码。不猜测原生 GUID、不通过宿主权限创建未知路径、不修改全局环境变量。默认策略保证该引导程序所需的精确 Node 只读授权，即使关闭可选工具发现；自定义策略缺少 Node 授权时明确拒绝。

run 自动 dispose；spawn 调用者必须 dispose。仅在确认原生进程终态与资源释放后删除本次创建的目录。删除失败保留身份信息，在本 Runtime 进程内每 10 分钟重试（定时器不会阻止退出）。不跟随目录联接，不按名称或年龄删除未知目录。启动/退出异常且无法确认原生释放时保留现场；不承诺跨重启自动清理，也不接管 Windows 原生 AppContainer 注册及系统目录。旧工作区容器残留应确认对应进程退出后另行清理。

## Windows 开发工具链接限制

Windows MXC 的文件读写权限不等同于创建符号链接/Junction 的权限。若原生后端拒绝链接创建，不扩大文件范围、不修改系统开发者模式、不在宿主代替沙箱创建链接。

例如宿主 pnpm 12 与项目固定 pnpm 10 不同，pnpm 12 自动切换版本时可能因包管理器存储的项目注册链接而失败。优先使用本机已安装且符合项目版本要求的 pnpm；也可显式使用 npm 的版本化执行方式（需要允许下载且 npm 可用）：

```sh
npm exec --yes --package=pnpm@10.15.0 -- pnpm --filter @rcm/sandbox typecheck
```

以上版本仅为当前 RCM 仓库示例，其他项目以自身 packageManager 为准。不自动重写 pnpm 命令、不禁用项目版本检查；依赖安装若本身需要创建链接，仍可能受原生隔离限制。

## Windows UI 兼容性

Windows ProcessContainer 使用 `ui.disable: false`，解决常见控制台程序的 `0xC0000142` 初始化失败；其他平台维持原 UI 限制。仍请求禁止剪贴板及输入注入，不承诺完全 UI 隔离，检测和执行结果明确报告此限制。该设置不改变文件及网络策略。Runtime 继续拒绝远程直接调用其禁止的 Shell；批处理解释器由 Sandbox 内部固定选择，不开放额外远程命令入口。

## 常见配置错误

### MXC 原生依赖无法加载

MXC 的 Koffi 原生 FFI 依赖包含平台专用预编译包。项目在 pnpm 10 的 `onlyBuiltDependencies` 中明确允许 Koffi 安装脚本，不开放其他依赖的构建脚本。若报 `Cannot find the native Koffi module`，先确认平台对应预编译包安装完整；Windows 下若重装时报 `EPERM` 且涉及 `koffi.node`，先退出正在使用该模块的进程（例如 Runtime），再重新安装项目依赖。可通过 `tasklist /m koffi.node` 查询占用进程。重新安装后重启 Runtime，重新检测环境。不要跳过原生能力校验。

Windows 目录联接目标已不存在时，仅接受仍处于同一权限树且可验证真实祖先的链接；跨权限、跨授权树或无法解析的链接仍然拒绝，并指出具体路径。

### 通用共享资源与文件别名

除上述明确的标准安装布局外，不依据语言或目录名称自动授权共享资源。主动调用 `discoverSharedPaths(cwd)` 可在工作区内根据实际文件身份和硬链接数量发现外部共享候选；工作区内完整的内部硬链接不生成候选。候选按首级分支聚合至共同祖先，单个文件返回精确路径，不返回整个工作区。候选可能包含源码、缓存、构建产物或其他数据，不代表可信，也不自动授权。主动调用 `discoverToolPaths(cwd)` 返回实际可执行工具名称、真实授权路径及是否属于默认工具。常用工具通过独立安装标志确定安装范围，其他工具仅提供精确文件候选，不自动授权。Windows 发现的批处理启动器仍需满足执行策略及参数安全限制。

Runtime 可使用 `sandboxPolicy: {}` 启用默认开发策略。可选设置包括 `allowNetwork`、`allowHostLoopback`、`additionalPaths`、`protectedPaths` 和 `environment`。保存和执行时根据本机情况生成策略。PATH 目录仅缓存候选文件名，目录修改时更新，真实路径与权限每次复核。独立 SDK 仍可直接传入完整策略。

```ts
{ path: absoluteResourcePath, access: 'read', shared: true }
```

共享规则仅允许在 `filesystem.baseline: 'native'` 下使用，表示接受该资源内的外部硬链接内容，MXC 执行实际只读限制；不会自动授予外部链接路径，也不能依靠共享规则覆盖显式拒绝的文件身份。普通可写资源仍拒绝外部硬链接。严格模式不允许共享规则。共享资源的更新应在宿主完成；需要在沙箱内修改的资源应使用独立副本并明确授予写入权限。

文件校验采用有界并发，不再以文件总数限制大型项目。共享规则中的普通文件在无受保护硬链接对象需要核对时无需逐个读取 inode；目录、设备、重解析点和普通授权文件仍检查。同卷拒绝目录出现硬链接时会核对其对象身份，防止由共享规则引入显式禁止对象。检查为启动前快照，不承诺防护并发恶意宿主修改。

## 本地配置与验收

Runtime 的工作区授权可单独保存 `sandboxPolicy`；未配置表示普通执行，而不是沙箱执行失败后的降级。启用时通过本机 API 校验策略；启动前再次校验。配置无效时拒绝执行。云端只传输稳定错误码，绝对路径和具体诊断保留本机。

```sh
pnpm --filter @rcm/sandbox build
pnpm --filter @rcm/sandbox test
pnpm --filter @rcm/sandbox test:integration
```

集成测试按文件并行运行，交互终端为每个运行中的文件原地显示旋转指示、当前检查项及用例累计耗时。CI 和重定向输出只在检查项变化时记录步骤，不输出动画。两种模式均由运行器从该用例首次上报开始计时，切换检查项时不重置。各文件保留独立的 Node 测试报告，末行汇总全套通过、失败、跳过数量和实际总耗时。相同策略下的本地 Git 操作和 Windows 系统命令分组执行，超时、取消、不同权限策略仍独立验证。

CI 使用 Node 24 的 Linux、Windows、macOS 矩阵执行 `test:integration`，三个平台都必须通过真实隔离测试，不支持的宿主或工作负载失败而不是跳过。Windows 需要 Node 24.21.0+（24 系列）或 26.8.0+（26 系列），以及支持原生 PSEC 的 Windows 11 更新版本，Windows Server runner 未必支持。MXC 已知在非交互会话可能出现 0xC0000142，参考 [MXC #1465](https://github.com/microsoft/mxc/issues/1465)；Git shell hooks 也存在原生兼容性问题，参考 [MXC #1962](https://github.com/microsoft/mxc/issues/1962)。不能将 SDK 探测成功或系统命令成功等同于 Node/Git 验收通过。普通 Runtime CI 仍使用 Node 22 验证可选能力。
