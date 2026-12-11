# AGENTS.md — Remote Code MCP 项目协作规范

本文件适用于整个仓库。开发者及 AI 编码助手修改代码前应阅读本文件；以当前源码和实际业务需求为准，文档不能替代代码验证。

## 一、项目定位与架构

Remote Code MCP（RCM）是基于 pnpm workspace 的 TypeScript monorepo。其目标是在用户授权下，让 ChatGPT 等 MCP 客户端通过远程 Server 安全调用用户本地工作区的文件、Git 和命令。当前采用 **Server + Console + Website + Docs + Runtime + Protocol** 六部分。RCM 是安全的远程计算与开发工具调度平台，不重新实现文件系统、Git、Shell、搜索引擎或其他成熟基础工具，也不是通用 OS 沙箱平台。

主要调用链：

```text
MCP 客户端（ChatGPT 等）
    │ HTTPS / MCP Streamable HTTP / OAuth 2.0
    ▼
apps/server（NestJS Server） ── MySQL（Drizzle）
    │ WSS / 设备身份认证 / RPC
    ▼
apps/runtime（本机 Node.js 服务）
    ├── 本地管理 API + Vue Web UI（仅回环访问）
    └── 已授权 Workspace → File / Git / Command

apps/console（Vue Web 管理台） ── HTTPS ──► apps/server
packages/protocol（共享 RPC、Zod Schema、类型契约）
```

### 目录与职责

- `apps/server/src/app.module.ts`：NestJS 根模块装配；`main.ts` 为入口，`config/env.ts` 统一读取配置。
- `apps/server/src/modules/`：按业务领域组织 `auth`、`account`、`admin`、`core`、`device`、`approval`、`audit`、`notification`、`oauth`、`mcp`、`task`。Controller/MCP Tool 处理协议入口，Service 负责业务规则、授权与编排，Repository 负责 SQL、持久化和数据库事务。Service 类应在 `@Injectable()` 前提供多行中文 JSDoc，按「业务用途」「主要职责」「职责边界」「安全约束」组织，每项独立成行，说明真实业务语义、协作关系及适用的安全或数据约束；无专属安全约束时可省略该项，不编造规则或机械重复代码。业务 Service、Controller、MCP Tool 不直接访问 DatabaseService 或 ORM；跨领域协作依赖业务 Service，不导出其他领域的 Repository。事务内必要的行锁、原子条件复核及连接有效性检查保留在 Repository，HTTP 错误映射由 Service 负责。
- `apps/server/src/modules/device/`：`connection/` 持有设备身份与唯一在线连接注册表，`transport/` 管理 WebSocket 生命周期和消息分发，`query/` 负责当前账号的设备和工作区只读列表查询（组合实时在线状态，不收纳其他子领域的数据库查询），`workspace/` 负责授权快照同步，`pairing/` 负责配对及撤销，`rpc/` 负责授权、请求响应、超时和审计（特殊工具逻辑按 `rpc/operations/` 领域组织），`file-transfer/` 负责一次性票据与流中继，`notifications/` 负责 Runtime 原生通知与 ACK。外部调用方直接注入所需服务，不引入聚合所有服务的 Hub。
- `apps/server/src/modules/approval/`：RPC 审批路由、原连接约束、授权复核、决定确认和卡片结算；由 RPC 提供绑定原请求的授权回调，不反向依赖 DeviceModule。
- `apps/server/src/modules/audit/`：`operation/` 负责工具操作审计读写、结果分类与脱敏；`security/` 负责管理面安全事件读写，各自的 Service 和 Repository 就近组织。操作审计故障只记录安全诊断，不覆盖 RPC 结果；安全审计故障维持向调用者传播。
- `apps/server/src/modules/notification/`：Bot 注册、连接生命周期、账号绑定、交互卡片和结果投递；消息模板按用途组织，底层平台适配继续使用 bot-sdk。NotificationModule 不依赖 DeviceModule 或 ApprovalModule。
- `apps/server/src/modules/mcp/`：MCP 协议入口和工具注册；按领域组织工具，使用统一的注册入口。
- `apps/server/src/modules/task/`：Server 本地任务结果通知，独立于设备 RPC 和命令审计；只允许向当前账号有效绑定的渠道投递，正文不持久化。
- `apps/server/src/infrastructure/database/`：Drizzle Schema、`pool.ts` 连接创建、`database.service.ts` 全局数据库连接池及 ORM 生命周期；禁止在基础设施中实现审计等业务，不保留 Store 或通用 one 查询封装；迁移产物位于 `apps/server/drizzle/`。
- `apps/website/`：Astro 独立静态官网，负责公开产品展示、文档、控制台和代码仓库导航；不承载后端业务。
- `docs/`：VitePress 文档站，承载产品用法和部署说明。
- `apps/console/src/`：Vue 3 + Vue Router + Pinia + Element Plus；页面在 `views/`，页面复用组件在 `components/`，界面业务状态在 `composables/`，API 请求在 `api/`。
- `apps/runtime/src/connection/`：管理 Server 连接及重连。
- `apps/runtime/src/workspace/`：管理本机目录、Server 配置、工作区授权；`filesystem/` 集中管理跨 File、Git、Command 使用的授权路径边界、基础文件 IO 及内容摘要。各工具在所属领域处理权限、审批和操作语义。
- `apps/runtime/src/requests/`：RPC 请求分发、审批策略、审批队列与资源核验。
- `apps/runtime/src/operations/`：File、Git、Command 统一使用 `OperationHandler` 生命周期及各自的 `dispatch.ts`；公共 `dispatch.ts` 只装配领域路由，`executors.ts` 只负责通用访问校验、调度与结果契约校验。各领域统一将 `dispatch.ts` 置于领域根目录，实际工具及其专属辅助逻辑置于 `tools/`，跨工具共享的审批能力置于 `approval/`（审批决策使用 `policy.ts`，审批上下文使用 `context.ts`），公共基础能力置于 `core/`；文件搜索引擎适配及有界候选枚举置于 `file/search/`，命令风险分析、执行后端继续独立组织于 `risk/`、`execution/`。无对应职责时不创建空目录或空策略文件。操作的参数/安全检查、专属审批预览、资源快照及执行在对应工具就近实现，审批队列不维护工具专属分支。命令模块分别组织登记解析、执行策略、风险评估（`command/risk/`，`analysis/` 解析命令与脚本，`context/` 读取本地项目及程序来源，`profiles/` 管理开发工具行为，`rules/` 定义安全边界）及执行后端（`command/execution/`）；通用语法解析优先使用成熟解析库，业务模块只负责语义适配、风险决策及权限边界，不重复实现 Shell 分词器；风险规则不直接执行命令或处理审批；分析不得运行探测命令，无法确认的行为须审批；实际固定工具入口和审批资源指纹必须与分析结果一致。
- Git 专用工具在 Server 的 `modules/mcp/tools/git/` 和 Runtime 的 `operations/git/tools/` 下按 `branch`、`tag`、`history`、`worktree`、`staging`、`stash`、`integration`、`remote` 等业务子领域就近组织。每个 MCP 工具单独定义并由 `mcp-tools.ts` 显式注册；Runtime 的 `dispatch.ts` 仅汇总各工具生命周期入口，业务校验、审批与执行留在对应子领域。真正跨子领域复用的 Git 执行、安全会话、审批计划及路径处理放在 `git/core/`，不按新增/旧版或查询/修改重新聚合业务实现。
- `apps/runtime/src/local/`：只监听回环地址的本地管理服务及设备配对、工作区和审批 API。
- `apps/runtime/web/src/`：Runtime 内置 Vue 管理界面。
- `packages/notifier-sdk/`：独立的 Windows/macOS 系统通知 SDK，负责原生适配、环境检测、通用通知事件与资源生命周期，不依赖 Runtime、Server 或 Protocol。Runtime 注入品牌和日志配置，负责通知业务及审批复核；真实桌面交互测试仅在 SDK 开发命令中执行，不进入生产 API、状态协议或管理界面。
- `packages/protocol/src/`：Server、Runtime 与前端共享的 RPC 操作元数据、Zod 契约和脱敏审计数据结构。`operations.ts` 统一定义操作名称、权限及展示文案；`tools/` 按业务领域组织同一操作的 RPC 与 MCP 输入输出契约，禁止按新增/原有操作分组。消费者统一从包公共入口导入，协议包使用 Vite Library Mode 与 unplugin-dts 生成 `.mjs`、`.cjs`、`.d.mts`、`.d.cts` 产物，通过标准条件导出提供 CJS/ESM 入口，不通过 Vite alias 引用其他包源码。应用独有的审批及执行逻辑留在对应应用。

### 架构与安全边界

1. **身份与授权**：MCP 客户端经 OAuth 2.0 授权访问 Server；Runtime 以设备凭据建立 WSS 出站连接。Server 校验用户、设备及工作区归属；Runtime 再按本机工作区授权和五类权限策略执行。
2. **本地数据隐私**：工作区绝对路径、文件内容、命令参数、审批详情和 AI 对话不作为 Server/Console 的持久化业务数据。Server 仅转发必要的 RPC 数据；操作审计只记录允许的脱敏元数据。
3. **工作区授权隔离**：本地目录定义与各 Server 的工作区授权分离。设备或授权撤销必须使后续请求失效。
4. **文件 IO 与传输**：工具复用 Runtime 的基础 IO。二进制字节流与 RPC 控制信令分离，协议编码集中在边界层。文件流领取时复查授权，临时凭据限定传输对象和有效期；覆盖文件前检查传输完整性、当前权限和目标版本。
5. **Git 操作**：使用独立的 Git 工具及对应权限策略，不通过临时 Shell 命令绕过。使用本机 Git 原生配置及认证机制，不重写 SSH 或远程地址语法；普通配置默认允许，保留明确危险的仓库配置、授权边界、固定操作范围及审批复核。用户级开发配置属于本机信任范围，不提供 OS 级隔离。
6. **命令执行**：五类操作均遵循本机权限策略，审批模式逐次确认，完全允许模式自动执行正常操作，风险不确定或较高的命令须人工审批。明确禁止的操作直接拒绝。执行使用 Runtime 进程账号的系统权限，审批与超时属于应用层控制。
7. **数据库**：Server 使用 Drizzle ORM 与 MySQL；Schema 是数据库结构变更的来源。部署执行已提交的迁移，不在部署环境自动生成迁移文件。

## 二、强制开发约束

### 1. 非必要不自研，优先性能与简单实现

- 优先使用标准库、操作系统能力及成熟第三方工具；RCM 负责授权、安全决策、审批、工具调度和结果标准化，不重复开发通用搜索、文件复制、Git 或 Shell 解析算法。
- 引入依赖须考虑维护状态、许可证、平台架构覆盖、安装部署与安全边界；第三方工具不得自行扩大工作区权限，不向任意 Shell 传递未经核验的参数。
- 减少不必要的重复文件读取、摘要计算、目录遍历、进程创建及风险评估；性能收益以真实测量为准，不为低频冲突建立通用资源锁、事务、调度器或多层执行框架。
- 保留必要的路径安全、授权复核、审批资源指纹、意外覆盖保护、版本校验及传输中断清理。已有轻量一致性保护服务于实际业务，不扩展为通用并发系统。

### 2. 禁止无意义的防御性编程

- 只处理真实业务要求、可合理发生的失败场景及明确的安全边界，不为不现实、基本不可能触发的假设增加大量校验、兜底、重试、兼容分支或包装层。
- 不使用宽泛 `try/catch` 隐藏错误，不为了“保险”重复校验已经由明确契约保证的内部数据。
- **本条不允许移除必要的身份认证、授权、输入校验、并发一致性、路径安全和资源清理**；这些属于产品真实安全要求。新增防护应说明具体风险及触发条件。

### 3. 数据库迁移必须由工具生成

- 修改数据库字段、索引、约束或表结构时，先修改 `apps/server/src/infrastructure/database/schema.ts` 中的 Drizzle Schema。
- **必须手动执行 `pnpm db:generate`**，检查工具生成的 SQL、快照及 `meta/_journal.json`，并将生成结果与 Schema 一起纳入变更。
- **严禁手写、复制拼接或直接修改迁移 SQL 和 Drizzle 元数据来代替生成**。如生成结果不符合预期，应调整 Schema 并重新生成，必要时说明人工介入原因。
- `db:generate` 与 `db:migrate` 是不同操作：前者生成迁移，后者连接目标数据库执行迁移；未经明确授权不得擅自运行生产数据库迁移。

### 4. 禁止随意抽象和提取公共方法

- 默认保持业务逻辑直接、清晰、就近实现，不为缩短文件、减少几行重复代码、预想未来扩展而引入公共函数、基类、适配器、工具包或新层级。
- **只有属于项目基础工具、且在相关适用场景中复用率达到 50% 以上时，才考虑抽象为公共能力**；抽象前应说明复用范围及收益。
- 领域专用的内部函数可以留在其业务模块内，但不得仅为了“架构更整齐”跨模块抽取。
- 评估抽象时，从入口沿一次实际调用检查阅读路径。只转发参数或代填固定值的几行代码优先就地保留，让调用目标和参数在当前文件可见。
- 不开展与当前需求无关的大规模重命名、拆文件或重构。

### 5. 模块内聚，相关逻辑就近组织

- 按业务领域组织文件；Controller、Service、Repository、校验及内部辅助逻辑应尽量与所属模块相邻。所有测试文件必须放在所属应用或包的 test 目录下，不得与源代码混放。
- 不把模块私有业务逻辑放入全局 `utils`、`common`、`shared` 或其他无业务归属的目录。
- 只有确实跨领域使用的底层契约才放到 `packages/protocol`；数据库基础设施保留在 Server 的 infrastructure。
- 新增文件之前先检查现有模块是否已有适当位置；优先修改现有实现，避免形成零散小文件。

- 将功能的对外契约引用、执行和专用处理放在所属领域，保持从入口到执行的路径清晰。集中注册入口负责汇总与装配；框架或协议适配层统一处理公共交互规则。
- 调整模块边界时，检查调用方和授权链，清理已被替代的聚合文件及转发层。通过现有对外入口验证契约、关键行为和权限边界。

### 6. 只新增与业务相关的代码和测试

- 新增或修改代码必须直接服务于业务需求、明确的缺陷修复或必要的安全与稳定性。
- 测试应验证真实业务行为、权限边界、失败恢复和已发生的回归问题；**不新增专门检查目录布局、分层规则、循环依赖或编码风格的架构测试/脚本**。
- 架构原则、依赖约束、命名规范、设计权衡写入本文件或业务文档，不以运行时代码或额外校验脚本表达。
- 不为了让测试通过而改变原有业务语义，也不为不现实的边界条件扩充测试矩阵。

### 7. 中文描述必须完整并与实现同步

- 无论新增还是编辑代码，所有涉及的关键逻辑、关键代码、函数定义和字段定义都必须提供准确的中文描述；编辑已有代码时，缺失的描述必须一并补齐。
- 关键逻辑和代码使用就近的中文注释说明业务目的、处理规则及必要的权限或安全边界；函数定义说明用途、参数与返回值的业务含义，字段定义说明含义及必要的取值约束、单位或默认行为。
- MCP 工具的 `description`、输入与输出 Schema 的 `.describe()` 以及接口、类型和配置中的字段说明均使用中文；工具名、字段名、代码标识符和协议约定值保留原有命名。
- **逻辑、函数行为或字段语义发生变动时，必须在同一次修改中同步更新对应注释、描述信息及相关文档**，不得保留与实际实现不一致的说明，也不得通过删除必要描述来规避维护。

### 8. Import 导入顺序

- ESLint 负责 import 分组、排序和自动修复，Prettier 仅负责代码格式；不额外启用其他 import 排序器。
- 分组顺序：副作用导入、`node:` 系统库、核心框架、第三方依赖、`@rcm/` 公共包、`@/` 别名、其他导入、父级相对路径、同级相对路径、有绑定的样式模块。组间空行，组内按插件规则排序；类型导入与对应模块同组。
- 副作用导入（包括无绑定的样式）保留相对顺序，涉及初始化依赖时须核对执行顺序；不自动排序 export。
- 最后一个 import 与后续代码之间至少保留一个空行，由 ESLint 自动检查和修复；import 组内及组间空行仍由排序插件管理。
- 使用 `pnpm lint:fix` 修复导入顺序，随后执行 `pnpm format`，最终按第三节完整验收流程检查。

### 9. 通用产品文案与客户端名称

- 通用功能、连接、授权、安全及隐私说明统一使用「AI 客户端」，不得将通用能力限定为某一具体 AI 产品；涉及 MCP 协议的技术说明可使用「MCP 客户端」。
- 具体平台的接入教程、兼容性说明、实际客户端名称及明确标注的示例应保留对应产品名称，不做机械替换。
- 权限说明须覆盖实际适用的文件、Git 和命令操作，区分 RCM 账号授权与 Runtime 本地权限及安全规则，不夸大操作系统隔离能力。

### 10. 构建产物清理

- 各应用和可构建包提供独立 `clean` 命令，仓库根目录 `pnpm clean` 统一清理构建产物（含文档站）；只清理所属输出目录，不删除依赖、源码、数据库迁移或用户配置。
- TypeScript 正式构建前通过 rimraf 清理对应输出目录；Vite、Astro、VitePress 优先使用框架自身的输出清理能力，不重复清理。清理工具由实际使用的包声明为开发依赖，确保 Docker 按包过滤安装时可用。命令风险分析遵循通用项目脚本信任模型：用户预定义脚本中的已声明、已安装且入口可核验的本地依赖工具可以按实际参数及安全规则判断，不绑定 RCM 自身构建目录，不将临时命令或调用方追加参数视为预定义脚本内容。跨包共享依赖版本由 pnpm catalog 统一维护。
- Runtime 后端与 Web 分别构建到 `dist/server` 和 `dist/web`，独立构建不得删除另一侧产物；完整清理通过 Runtime 的 `clean` 命令执行。Server 开发监听首次启动前清理一次，后续保留增量编译。

## 三、修改与验收流程

1. 先阅读目标模块现有代码、调用方和相关测试，明确问题及业务影响；避免凭猜测修改。
2. 采用最小且完整的业务改动，保留原有行为和权限边界；按第二节第七条补齐本次涉及的关键逻辑、关键代码、函数定义和字段定义的中文描述，并同步更新因逻辑变动而过期的说明。
3. 涉及协议变化时同步更新 `packages/protocol` 及 Server/Runtime 的实际使用方；涉及数据库结构变化严格执行第二条。
4. 只增加能够验证此次业务改动的测试。开发过程中可优先运行相关模块测试，但不能代替最终全项目验收。
5. 所有代码及文档修改完成后，必须按下列顺序完成最终验收，与 Ubuntu CI 的全量检查、测试及构建保持一致；跨平台检查范围见 CONTRIBUTING.md：
   - `pnpm lint:fix`：修复 ESLint 问题及 import 分组排序。
   - `pnpm format`：在 ESLint 自动修复之后统一 Prettier 格式。
   - `pnpm check`：完整执行 lint、typecheck 和 format:check；不得仅以 lint 和 typecheck 通过代替完整检查。
   - `pnpm test`：执行全量回归测试。
   - `pnpm build`：验证全项目生产构建及文档构建。
6. 最终验收必须针对实际交付的最终文件版本。验收期间发现问题应先修复，再重新按上述顺序验收；验收后如再次修改文件（包括自动修复、格式化或提交钩子产生的变更），必须重新验收，不得沿用修改前的检查结果。所有检查退出码均为 0 后才能认定验收通过。
7. 数据库结构变更时按第二节第三条执行 `pnpm db:generate`，不得以最终验收代替迁移产物检查。
8. 交付时报告实际修改文件、验证命令、退出状态及未验证事项。AI 客户端在需要通过 RCM 交付任务结果时，使用 `task_report_result` 提交一次真实最终摘要；不要逐次报告中间操作，不得虚报未执行的验收。不得把命令超时或仅看到各模块日志完成描述成全项目退出码为 0；验收失败或未完成时应明确报告，不得声称全部通过。
9. 未经用户明确要求，不执行 Git Commit、Push、部署、生产数据库迁移或清理用户已有修改。

## 四、文档范围与归属

- **`AGENTS.md` 只收录长期适用的项目级规范与原则**，包括通用开发约束、项目独有的架构与安全边界、模块职责、协作流程及验收约定。
- 具体需求、业务规则、接口字段、参数限制、实现细节和使用流程记录在对应的业务文档、接口文档或部署文档。单次重构的改动与验收结果记录在任务或 PR 中，可复用的结论提炼为原则后再纳入本文件。
- 架构约束由协作规范指导，运行时代码和测试聚焦实际行为与安全边界。

## 五、版本发布规范

- 遵循 CONTRIBUTING.md 的分支与版本发布流程，提交采用 Conventional Commits，scope 可选。
- Release Please 统一维护产品版本、各模块版本、CHANGELOG、Tag 和 GitHub Release；未经明确授权不得合并发布 PR、手动打 Tag 或发布版本。
- CI 优先使用 GitHub Actions 原生条件及 pnpm 包过滤，不引入专用调度脚本。Release Please 发布 PR 可精简合并前检查，但正式发布必须通过 main 三平台 CI；发布 PR 的修改范围在合并前人工核对。
- 涉及协议、数据库迁移、权限或配置不兼容变化时，在提交及发布说明中明确升级影响。
