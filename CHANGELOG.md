# Changelog

## [0.17.2](https://github.com/aysirui/remote-code-mcp/compare/v0.17.1...v0.17.2) (2026-12-29)


### Bug Fixes

* **runtime:** 修复依赖目录普通资源操作被误拦截的问题 ([7879f5c](https://github.com/aysirui/remote-code-mcp/commit/7879f5c9941fc84247d5e8c53b1228c3118eb6d3))

## [0.17.1](https://github.com/aysirui/remote-code-mcp/compare/v0.17.0...v0.17.1) (2026-12-22)


### Bug Fixes

* **runtime:** 修复安全策略重构引入的 CI 回归 ([c85e4c6](https://github.com/aysirui/remote-code-mcp/commit/c85e4c611ae8770a7434c3807a389dca2e0b244f))


### Refactoring

* **runtime:** 重构资源访问策略并优化文件安全检查 ([f66cd99](https://github.com/aysirui/remote-code-mcp/commit/f66cd994ba1e00a00961bdd20066bdd5c910a837))

## [0.17.0](https://github.com/aysirui/remote-code-mcp/compare/v0.16.1...v0.17.0) (2026-12-21)


### Features

* **runtime:** 完善本地诊断日志及命令输出治理 ([11f4cd7](https://github.com/aysirui/remote-code-mcp/commit/11f4cd77b57ef707c99998f4f7345d58ffdf96ca))

## [0.16.1](https://github.com/aysirui/remote-code-mcp/compare/v0.16.0...v0.16.1) (2026-12-18)


### Bug Fixes

* **runtime:** 修复 Git Worktree 和项目依赖目录移动的安全误拦截 ([b8f6388](https://github.com/aysirui/remote-code-mcp/commit/b8f6388e1b4d3f0bf9f1114175419ee54b0754d0))

## [0.16.0](https://github.com/aysirui/remote-code-mcp/compare/v0.15.1...v0.16.0) (2026-12-16)


### Features

* **runtime:** 简化命令沙箱配置并调整风险审批规则 ([4954f9d](https://github.com/aysirui/remote-code-mcp/commit/4954f9d8fc2f0a336dee37322fdb2a298bbd9772))
* **sandbox:** 新增跨平台原生沙箱及工作区命令隔离 ([63674cc](https://github.com/aysirui/remote-code-mcp/commit/63674ccbe18016327311ce8be037358f263aabf6))


### Bug Fixes

* **approval:** 统一 Git 审批策略并修复 Bot 卡片交互 ([23aedb0](https://github.com/aysirui/remote-code-mcp/commit/23aedb0d51ab378dbf91a03a2bb97d0bbb123bdf))
* **runtime:** 优化完全允许模式审批策略及命令成功通知时长 ([90bc18f](https://github.com/aysirui/remote-code-mcp/commit/90bc18f610f2101a3b1e01e7ee04c14669dd191e))
* **ui:** 补全工作区操作图标并优化系统通知设置弹窗布局 ([8e954cd](https://github.com/aysirui/remote-code-mcp/commit/8e954cdd668eafb8589778138b9859e6d96c18d6))

## [0.15.1](https://github.com/aysirui/remote-code-mcp/compare/v0.15.0...v0.15.1) (2026-12-14)


### Bug Fixes

* **git:** 独立配置操作超时并完善远程同步诊断 ([4caef53](https://github.com/aysirui/remote-code-mcp/commit/4caef533590519f7b623ffb0849b486ebfa4d2b2))

## [0.15.0](https://github.com/aysirui/remote-code-mcp/compare/v0.14.0...v0.15.0) (2026-12-12)


### Features

* **git:** 优化远程操作审批通知及错误诊断 ([a66fb48](https://github.com/aysirui/remote-code-mcp/commit/a66fb488496845003a1276fcde5ceb81994c0438))

## [0.14.0](https://github.com/aysirui/remote-code-mcp/compare/v0.13.1...v0.14.0) (2026-12-11)


### Features

* **notification:** 支持 Windows 通知中心延迟交互 ([cd25d5e](https://github.com/aysirui/remote-code-mcp/commit/cd25d5e155235ec8120f2f4aebffa0b8e0a70298))

## [0.13.1](https://github.com/aysirui/remote-code-mcp/compare/v0.13.0...v0.13.1) (2026-12-11)


### Bug Fixes

* **notification:** 优化系统通知权限诊断展示 ([47d0b1d](https://github.com/aysirui/remote-code-mcp/commit/47d0b1d353f6b6b196773f28b64c1fd26a485615))
* **runtime:** 优化项目脚本风险分析，减少正常开发命令误审批 ([cf5b471](https://github.com/aysirui/remote-code-mcp/commit/cf5b471fb1ef789b2f1841e8d8897b2a49fe0220))

## [0.13.0](https://github.com/aysirui/remote-code-mcp/compare/v0.12.0...v0.13.0) (2026-12-10)


### Features

* **notification:** 完善系统通知环境诊断及送达验证机制 ([bdbe96d](https://github.com/aysirui/remote-code-mcp/commit/bdbe96d9a9c523e6fc97b0ec4494059abecabc5d))
* **rcm:** 扩展 Git 专用工具体系并重构工具领域架构及共享协议 ([a63bbf4](https://github.com/aysirui/remote-code-mcp/commit/a63bbf482ee181c7407e10291aabb9dfecaad690))


### Bug Fixes

* **runtime:** 优化系统审批通知并统一 Bot 审批交互 ([5da3cd6](https://github.com/aysirui/remote-code-mcp/commit/5da3cd624a598095591c5d578fa8b5ee0cedb661))

## [0.12.0](https://github.com/aysirui/remote-code-mcp/compare/v0.11.1...v0.12.0) (2026-12-10)


### Features

* **runtime:** 优化本地管理认证机制及终端交互体验 ([0c1a3fc](https://github.com/aysirui/remote-code-mcp/commit/0c1a3fcbd36bb26b2043ec73749ccfac196b5c03))
* **runtime:** 增强终端交互提示及日志协调输出机制 ([3eb5d80](https://github.com/aysirui/remote-code-mcp/commit/3eb5d8061e6d777320b166bab64f84e30d43f990))
* **runtime:** 完善系统通知品牌标识、审批内容及故障恢复机制 ([c4a3050](https://github.com/aysirui/remote-code-mcp/commit/c4a305036b2fe3c2d396f7e8a91e576f6fb2e461))


### Bug Fixes

* **notification:** 统一 RCM 任务结果通知标题 ([cd96c07](https://github.com/aysirui/remote-code-mcp/commit/cd96c075dd58988ceff49ef8be0d2bb9cf9f8fd5))

## [0.11.1](https://github.com/aysirui/remote-code-mcp/compare/v0.11.0...v0.11.1) (2026-12-09)


### Bug Fixes

* **console:** 修复 Docker 构建时无法解析 @rcm/protocol 的问题 ([0f5dbf6](https://github.com/aysirui/remote-code-mcp/commit/0f5dbf6309ca3f36cbae232c3d05c8a56277bb5b))

## [0.11.0](https://github.com/aysirui/remote-code-mcp/compare/v0.10.1...v0.11.0) (2026-12-09)


### Features

* 新增 Runtime 交互式系统通知并统一多渠道审批机制 ([87c36d9](https://github.com/aysirui/remote-code-mcp/commit/87c36d9b291320fe62b7e83792d9dba944024006))

## [0.10.1](https://github.com/aysirui/remote-code-mcp/compare/v0.10.0...v0.10.1) (2026-12-09)


### Bug Fixes

* **runtime:** 文案说明修改 ([272356d](https://github.com/aysirui/remote-code-mcp/commit/272356d29ca7d5f3399ff0ae3012a078cf6485bc))

## [0.10.0](https://github.com/aysirui/remote-code-mcp/compare/v0.9.0...v0.10.0) (2026-12-08)


### Features

* **command:** 支持验证失败静默和最终验收通知 ([41c7439](https://github.com/aysirui/remote-code-mcp/commit/41c74399deef3434a61729c1036b90126a356f53))


### Bug Fixes

* 修复 Runtime 动态端口校验并完善官网构建配置 ([6d390eb](https://github.com/aysirui/remote-code-mcp/commit/6d390ebcbffd9109456529ee0e68e5791e4c8c5f))

## [0.9.0](https://github.com/aysirui/remote-code-mcp/compare/v0.8.0...v0.9.0) (2026-12-07)


### Features

* 优化工作区权限配置交互及按钮样式 ([e97e0e1](https://github.com/aysirui/remote-code-mcp/commit/e97e0e170bfca1c351b1eee2b8e881cfb4c284b5))


### Bug Fixes

* 优化文件安全校验与 Git 差异读取机制 ([cb95edf](https://github.com/aysirui/remote-code-mcp/commit/cb95edf59aff67283485ea9cde2e8870167b46d4))

## [0.8.0](https://github.com/aysirui/remote-code-mcp/compare/v0.7.0...v0.8.0) (2026-12-04)


### ⚠ BREAKING CHANGES

* 移除旧工作区权限结构，不提供历史权限自动转换机制。 升级后需在 Runtime 中重新配置并保存工作区权限，同时完成数据库结构迁移。

### Features

* **command:** 优化命令执行通知策略及完整命令展示 ([de74b4f](https://github.com/aysirui/remote-code-mcp/commit/de74b4f431d10b8209af007e1ad75da53e377362))


### Bug Fixes

* **console:** 完善安全审计中文描述及 AI 客户端通用文案 ([e1beaa2](https://github.com/aysirui/remote-code-mcp/commit/e1beaa2e7f6535c0dcefd209bed1867620b8fa11))


### Refactoring

* 统一工作区权限模型及审批执行机制 ([b8a8efb](https://github.com/aysirui/remote-code-mcp/commit/b8a8efb0bba2b351ce92cdef75d7a326f7e01f14))

## [0.7.0](https://github.com/aysirui/remote-code-mcp/compare/v0.6.0...v0.7.0) (2026-12-04)


### Features

* **command:** 重构命令权限审批模型及机器人通知机制 ([472858a](https://github.com/aysirui/remote-code-mcp/commit/472858a560e84ad1fb078190fc89108efea6e4ca))


### Bug Fixes

* **ci:** 修复代码格式检查失败并完善项目验收规范 ([9aec48c](https://github.com/aysirui/remote-code-mcp/commit/9aec48c09b15c3f5b9b422013e02bda22a999847))

## [0.6.0](https://github.com/aysirui/remote-code-mcp/compare/v0.5.1...v0.6.0) (2026-12-03)


### Features

* **runtime:** 扩展内置命令集，支持多种包管理器 ([ba1a23b](https://github.com/aysirui/remote-code-mcp/commit/ba1a23bc152aec2faad75d819d2739c3372f91a0))
* **server:** 完善运行日志并统一彩色控制台输出 ([9641566](https://github.com/aysirui/remote-code-mcp/commit/96415668c299dc34156d2baa807c59b918ecd4c8))


### Bug Fixes

* **approval:** 优化远程审批确认机制及并发处理 ([8f31d30](https://github.com/aysirui/remote-code-mcp/commit/8f31d30ffefb45b3b273fe3607d6a785ad17e9fc))

## [0.5.1](https://github.com/aysirui/remote-code-mcp/compare/v0.5.0...v0.5.1) (2026-12-01)


### Documentation

* **readme:** 优化开源项目介绍与使用指南 ([3b5cd0b](https://github.com/aysirui/remote-code-mcp/commit/3b5cd0b973f06043890e649653b4cebf45ba5138))

## [0.5.0](https://github.com/aysirui/remote-code-mcp/compare/v0.4.0...v0.5.0) (2026-11-30)


### Features

* 新增用户及工作区级运行配置并优化 Console 和 Runtime UI ([03fe87e](https://github.com/aysirui/remote-code-mcp/commit/03fe87eed76df933a0306b465a5363e294c2e9ba))


### Documentation

* 新增 Claude MCP 接入与使用指南 ([3241251](https://github.com/aysirui/remote-code-mcp/commit/3241251187b64c571e020848361698cd6b8f3575))

## [0.4.0](https://github.com/aysirui/remote-code-mcp/compare/v0.3.1...v0.4.0) (2026-11-27)


### Features

* **console:** 支持本地运行与 ngrok 公网接入 ([2875bf6](https://github.com/aysirui/remote-code-mcp/commit/2875bf6bdf80819b759a6263743330c1a98ea913))
* **mcp:** 扩展文件读写与预览并按领域组织工具 ([8f5b0f7](https://github.com/aysirui/remote-code-mcp/commit/8f5b0f753a514e4b053711054b8f16f36fca8592))
* **mcp:** 支持原文件流式传输与图片预览 ([7c4fb95](https://github.com/aysirui/remote-code-mcp/commit/7c4fb95ece25ee1a74fc349b810a4f69ff9a231d))


### Bug Fixes

* **mcp:** 修复流式上传和附件写入失败 ([2c9bb67](https://github.com/aysirui/remote-code-mcp/commit/2c9bb676ec6417497521a9cbb9382ef1d911e2a7))
* **mcp:** 明确文件缺失状态并补齐操作记录中文名 ([a847262](https://github.com/aysirui/remote-code-mcp/commit/a847262bb62e9b79bb40a2806c6e3910b22077cf))
* **mcp:** 移除文件内联读取模式 ([a69739f](https://github.com/aysirui/remote-code-mcp/commit/a69739fc6f54afabd53dda81e60c5251a3cffdfa))
* **oauth:** 修复 Console 登录后的授权回跳 ([9a68645](https://github.com/aysirui/remote-code-mcp/commit/9a686457201aeea2977f6b582c197deb8003163f))

## [0.3.1](https://github.com/aysirui/remote-code-mcp/compare/v0.3.0...v0.3.1) (2026-11-26)


### Documentation

* 完善 AI 客户端接入教程及 Runtime 和 Console 使用指南 ([aff1f2b](https://github.com/aysirui/remote-code-mcp/commit/aff1f2bcb1e95c224672980fb209c1d553f723d0))

## [0.3.0](https://github.com/aysirui/remote-code-mcp/compare/v0.2.0...v0.3.0) (2026-11-26)


### Features

* **oauth:** 支持自定义协议深链回调并优化授权页面 ([137c91d](https://github.com/aysirui/remote-code-mcp/commit/137c91de02c925dd921b85e0696038fad14c1f4b))


### Bug Fixes

* **runtime:** 修复公开环境变量模板被敏感文件策略误拦截的问题 ([48a0f0f](https://github.com/aysirui/remote-code-mcp/commit/48a0f0fa89f322ed6a41f48133e94ef327975cf2))


### Documentation

* 文档调整 ([c31b226](https://github.com/aysirui/remote-code-mcp/commit/c31b226bf3b6a2826400892df8af72cdb983fb75))

## [0.2.0](https://github.com/aysirui/remote-code-mcp/compare/v0.1.0...v0.2.0) (2026-11-25)


### Features

* refreshToken无感刷新 ([281c336](https://github.com/aysirui/remote-code-mcp/commit/281c336c3c257b9226ac7a47caa1abd33784f6fc))
* runtime 多服务器配置 ([2397fd2](https://github.com/aysirui/remote-code-mcp/commit/2397fd245f7e4b0bf55a463d2b35bf802d2dc4d9))
* SEO 优化 ([b172374](https://github.com/aysirui/remote-code-mcp/commit/b172374f791a4862a96f439c6af2d0b8d840cfe6))
* server env 配置读取 ([c9bccae](https://github.com/aysirui/remote-code-mcp/commit/c9bccae0f2686488314ec9dd4f1bbcd5af9d8e01))
* website应用创建 ([338f6a0](https://github.com/aysirui/remote-code-mcp/commit/338f6a0e943634666ae0486079696396b652cc3a))
* 初始化项目 ([6341a89](https://github.com/aysirui/remote-code-mcp/commit/6341a8926f97253a94df4d144dd76cfa077b8e52))
* 在线文档服务 ([6e2319d](https://github.com/aysirui/remote-code-mcp/commit/6e2319d8c45e286b8658975141480d842988f0a0))
* 增加创建目录,删除文件,移动文件等命令 ([f0cbc1d](https://github.com/aysirui/remote-code-mcp/commit/f0cbc1d7bb463d21e80d3f4ebd51d906362416d5))
* 完善 runtime 应用的日志输出 ([c26e3ec](https://github.com/aysirui/remote-code-mcp/commit/c26e3eca24a8107c6c7e0fbee0a5195a974f5fd2))
* 操作详情记录执行的命令信息 ([97109d2](https://github.com/aysirui/remote-code-mcp/commit/97109d263bed0d9ec5e4fe986c1f1cb9dd900be5))
* 格式化 runtime 日志输出 ([2fcc3ae](https://github.com/aysirui/remote-code-mcp/commit/2fcc3ae090e44fafc91e98fb970245b14d26f5bf))
* 注册账号需要邮件激活 ([4ba9cf4](https://github.com/aysirui/remote-code-mcp/commit/4ba9cf416c8d60c587594c4f82c919b2afaafb94))
* 界面功能优化 ([367f548](https://github.com/aysirui/remote-code-mcp/commit/367f54854095209a4e812c0db9e15ba4e0448791))
* 飞书、企微、钉钉机器人通知审批 ([0f55a0e](https://github.com/aysirui/remote-code-mcp/commit/0f55a0ec8be5c57a58a1ff7b8f4d623f1197123e))


### Bug Fixes

* compose 编排调整 ([c0b32a3](https://github.com/aysirui/remote-code-mcp/commit/c0b32a31d2513650b9d1e1b582bd67e600dfd0fe))
* docker 构建失败问题修复 ([1193986](https://github.com/aysirui/remote-code-mcp/commit/1193986b0d99b8e87c7e5e1243e0ec628825df8d))
* docker 构建报错问题修复 ([cb8f755](https://github.com/aysirui/remote-code-mcp/commit/cb8f7550808d412ce8faf9b61a26973aa8ccb600))
* **format:** 代码格式化 ([f4f9173](https://github.com/aysirui/remote-code-mcp/commit/f4f917381ebb48f4abb4c3a24105b32e210bf9c6))
* oauth refresh_token 问题排查 ([bdc41a0](https://github.com/aysirui/remote-code-mcp/commit/bdc41a076333d1ed9c64845b7072d3c5f213b62f))
* oauth refresh_token 问题排查 ([e6f938b](https://github.com/aysirui/remote-code-mcp/commit/e6f938bb60bdb08e3e2cdcd29d87b74d5d3ad835))
* website 无法访问修复 ([94fb784](https://github.com/aysirui/remote-code-mcp/commit/94fb784a330e4b88aa33a011f5b2beed1711946f))
* windows 系统构建开发报错 ([101c71d](https://github.com/aysirui/remote-code-mcp/commit/101c71dc871501fa046bcbf02f5ca35e01ebcaab))
* 修复oauth认证完成不能重定向的问题 ([a1a20f3](https://github.com/aysirui/remote-code-mcp/commit/a1a20f32fc7704a3057bafa0172a40e74ef885f3))
* 全部审批推送到机器人 ([433d529](https://github.com/aysirui/remote-code-mcp/commit/433d529f33dfcabc0a6864297014584da472383f))
* 写入审批包含自动和逐项审批 ([7a77f5a](https://github.com/aysirui/remote-code-mcp/commit/7a77f5a41eae7c70dd5eed4eeb9324f15c47a86a))
* 删除云端策略 ([8b1e8cd](https://github.com/aysirui/remote-code-mcp/commit/8b1e8cd0f5d1f29931695d60d248e26619fa5b59))
* 命令执行工具逻辑调整 ([29ee946](https://github.com/aysirui/remote-code-mcp/commit/29ee94624d502f7306886a8a070fda66c5337fe2))
* 审批推送详情调整 ([4d1361e](https://github.com/aysirui/remote-code-mcp/commit/4d1361eef9c242de45a180b250d471220d697fb1))
* 宽屏样式优化 ([1e82346](https://github.com/aysirui/remote-code-mcp/commit/1e823464c1938bdb382a1fd69e482ffd9785d60a))
* 工具定义增加 outputSchema ([5608db8](https://github.com/aysirui/remote-code-mcp/commit/5608db8b3506cdbc5b968cc8ca0689ec8e0be9c8))
* 应用 favicon 区分 ([83b3f8b](https://github.com/aysirui/remote-code-mcp/commit/83b3f8bf34a483c6447bd1081144ba74c13d8e29))
* 数据库重置 ([cd96929](https://github.com/aysirui/remote-code-mcp/commit/cd96929d60c04bab43eb91a9ae226fd79522bbd5))
* 文件删除问题报错修改 ([c65dc92](https://github.com/aysirui/remote-code-mcp/commit/c65dc92058309994a9cb8166021889b9b96721bd))
* 文档修改 ([af18d6f](https://github.com/aysirui/remote-code-mcp/commit/af18d6f0dd044ea14a6b8cfc535cb7d29219e669))
* 机器人审批卡片联调 ([d29d87a](https://github.com/aysirui/remote-code-mcp/commit/d29d87a2b8803ddb60aab4ddfc2c9f04ee0a14a1))
* 机器人审批推送问题修复 ([fad9e1b](https://github.com/aysirui/remote-code-mcp/commit/fad9e1b7b1623814289914f589393cf49a93e645))
* 机器人审批问题修复 ([dab9ee3](https://github.com/aysirui/remote-code-mcp/commit/dab9ee3786595908886edc03b86c7e74bdb295bd))
* 机器人审批问题排查 ([bc0c1d4](https://github.com/aysirui/remote-code-mcp/commit/bc0c1d4bb6c37e1c2ae1288ff002ec9123ae7621))
* 注册过程优化 ([3c8fc73](https://github.com/aysirui/remote-code-mcp/commit/3c8fc73618e0336bfb3c3270521806f115c2eb6b))
* 界面样式优化 ([e422e89](https://github.com/aysirui/remote-code-mcp/commit/e422e8960cd87c660fb76e25b330437ca85bf783))
* 统一 server 术语 ([b197f98](https://github.com/aysirui/remote-code-mcp/commit/b197f98211a1d732bb4c6c9affa350a82e6ae5b2))
* 重构 ([edb4ac9](https://github.com/aysirui/remote-code-mcp/commit/edb4ac9a19afb328bbf6f03a0db6e0f876d07a88))
* 页面时间时区问题修复 ([25cf6b6](https://github.com/aysirui/remote-code-mcp/commit/25cf6b65640c3b45b440024808f3950f363ac960))
* 页面样式优化 ([6df4bbb](https://github.com/aysirui/remote-code-mcp/commit/6df4bbb02dc879f98de76f320f504de03f531819))

## Changelog

本文件由 Release Please 在正式版本发布 PR 中自动维护。未发布的功能及修复以 Git 提交记录为准。
