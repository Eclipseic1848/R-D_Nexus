# 研枢工程规范

接续本项目先读 [handoff.md](handoff.md)。

本机只在 F:\new branch\R&D_Nexus 开发、切换分支和合并代码。依赖安装、服务启动、构建和测试均从该目录执行。禁止创建 Git worktree，也不要选用会自动创建 worktree 的模式。

## 硬性开发与验收规则

- 以实际用户的岗位和业务流程为准开发和展示。验收时从用户日常使用的入口进入，按岗位完成对应业务操作。
- 禁止任何形式的防御性开发和防御性文案。禁止为预先回应质疑或向评审解释实现而额外添加限制、操作步骤、提示或兜底逻辑。页面、智能体回复和操作反馈统一使用业务用语。
- 权限检查、业务校验、审批和错误处理按实际业务规则实现。需要用户处理时，写清当前状态、具体原因和可采取的下一步。
- 日期默认值、业务计日、时间输入与展示统一采用 Asia/Shanghai。界面使用常规日期或时间格式，用户直接填写日期和时间。
- 助手按业务生命周期归属模块。在对应的列表和记录详情中，用明确的业务动作提供入口，助手结果、历史与原业务记录可相互回查。
- 助手入口在鼠标悬停或键盘聚焦时显示一句具体业务用途。同一助手在列表、详情和其他入口使用一致的说明。
- 业务列表中同一记录的助手入口平铺展示，统一图标、文字对齐和间距，窄屏自动换行。
- 测试阶段不设平台侧助手调用次数限额或配额。新增助手使用限制须由用户明确确认。

## 已确认的设计方向

研枢按正式业务系统开发，首批面向公司内网多人使用。试点库使用业务人员的个人账号和真实业务记录。开发和验收可使用独立数据库与测试账号。试点验收包括按岗位协作办理、审计回查、部署和备份恢复。

前端沿用 React 和 Vite，业务服务沿用 Node.js。新增和重构的业务模块优先使用 TypeScript。在已有业务验收的基础上逐步迁移，前后端复用接口类型，构建运行严格类型检查。用户输入、导入数据和模型结果继续由业务服务校验。

平台以日常增删改查和业务办理为主，采用研发中心独立标志、深蓝导航与浅蓝灰工作区，需求池为默认入口。需求、项目、产品、任务、日报分别使用业务名称、专用字段与操作流程。从项目新增任务、从产品新增版本时自动带入关联。本体约束在保存、关联、流转时生效，关系追溯与统计为辅助视图。PRD F01–F28 提供业务规格参考，现有 160 类本体提供模型基础。优先覆盖需求管理事项。普通表单与智能工具共用受权限控制的业务接口。界面使用正常业务名称，内部记录来源属性与交付说明保持真实。任务完成、证据齐全、需求验收、产品发布分别判断。

分析需求入口从首轮接入真实 DeepSeek，支持用户输入原始需求、上传资料和自由追问，逐项分析随对话更新，依据定位到对话原文与资料段落。模型凭据仅由各运行环境的服务端读取。智能体采用 Mangrove/Codex 式任务对话，继承当前用户角色和数据范围；业务提案由用户确认后执行，关键审批、验收、发布保留人员权限与审计。

分析结果按项修改并由经办人确认到需求池。需求详情集中展示客户原话、附件、投入估算和计算依据，并可返回原会话。继续追问产生的分析经再次确认后才能写入需求。

新业务助手基于 CoreMind。已确认的知识与 Skill 按版本发布，适用的新会话可以引用知识和加载 Skill。从需求详情启动项目计划助手，沿用适用修订和证据，由项目经理确认保存任务及里程碑。

以智能体对话提供的入口，由模型结合上文理解问题，按需读取当前账号可见的业务依据并生成答复。核算、权限和业务状态由服务端判定。验收包括换一种问法、基于上文修改结果、从答复打开依据核对原文。

用户验收以正式站页面为准。改动验证通过后按 [handoff.md](handoff.md) 的流程直接发布到正式站，发布后从实际入口核对。需要本机开发或隔离复验时，自行启动相应服务和浏览器。

登录页仅展示华苏企业标志、研枢名称、研发中心管理平台全称、简洁用途说明和必要的登录操作与反馈。

Before making substantial visual changes, use the Product Design plugin's `get-context` skill when the visual source is unclear or no longer matches the current goal. When the user gives durable prototype-specific design feedback, preferences, or decisions, record them in `AGENTS.md`.

When implementing from a selected generated mock, treat that image as the source of truth for layout, component anatomy, density, spacing, color, typography, visible content, and hierarchy.

应用界面位于 `src/`。Sites 静态预览沿用 `.openai/hosting.json`、`worker/index.js`、`scripts/prepare-sites-build.mjs` 和 `tests/sites-worker.test.mjs`。交付 Sites 静态预览前运行 `npm run build` 和 `npm run test:sites`，检查 `dist/client/index.html`、`dist/server/index.js` 和 `dist/.openai/hosting.json` 三项构建产物。
