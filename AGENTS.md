# Prototype Instructions

接续本项目先读 [handoff.md](handoff.md)。

仓库根目录就是平台工程目录。依赖安装、服务启动、构建和测试均从仓库根目录执行。工程直接位于仓库根目录，启动、构建与测试均从根目录执行。

## 硬性开发与验收规则

- 以实际用户的岗位和业务流程为准开发和展示。验收时从用户日常使用的入口进入，按岗位完成对应业务操作。
- 禁止任何形式的防御性开发和防御性文案。禁止为预先回应质疑或向评审解释实现而额外添加限制、操作步骤、提示或兜底逻辑。页面、智能体回复和操作反馈统一使用业务用语。
- 权限检查、业务校验、审批和错误处理按实际业务规则实现。需要用户处理时，写清当前状态、具体原因和可采取的下一步。
- 日期默认值、业务计日、时间输入与展示统一采用 Asia/Shanghai。界面使用常规日期或时间格式，用户直接填写日期和时间。

## 已确认的设计方向

用户最新纠正：平台以日常增删改查和业务办理为主，不能把看板、本体图或通用“新建档案”作为主要体验。采用研发中心独立标志、深蓝导航与浅蓝灰工作区，需求池为默认入口；需求、项目、产品、任务、日报分别使用业务名称、专用字段与操作流程。从项目新增任务、从产品新增版本时自动带入关联。本体约束在保存、关联、流转时生效，关系追溯与统计为辅助视图。此平台是验证本体管理价值的可操作业务载体。PRD F01–F28提供假设场景与业务细节，现有160类本体提供模型基础。当前阶段优先覆盖需求管理事项，以真实操作验证统一身份、修订、关系、规则与证据，平台最终形态保持开放。普通表单与智能工具共用受权限控制的业务接口。界面使用正常业务名称，不展示“示例数据”标签；内部记录来源属性与交付说明保持真实。任务完成、证据齐全、需求验收、产品发布分别判断。

分析需求入口从首轮接入真实 DeepSeek，支持用户输入原始需求、上传资料和自由追问，逐项分析随对话更新，依据定位到对话原文与资料段落。模型凭据仅在本机服务端使用。智能体采用 Mangrove/Codex 式任务对话，继承当前用户角色和数据范围；业务提案由用户确认后执行，关键审批、验收、发布保留人员权限与审计。

分析结果按项修改并由经办人确认到需求池。需求详情集中展示客户原话、附件、投入估算和计算依据，并可返回原会话。继续追问产生的分析经再次确认后才能写入需求。

新业务助手基于 CoreMind。已确认的知识与 Skill 按版本发布，适用的新会话可以引用知识和加载 Skill。从需求详情启动项目计划助手，沿用适用修订和证据，由项目经理确认保存任务及里程碑。

Run the local server yourself and open the preview in the browser available to this environment. Do not give the user server-start instructions when you can run it.

Before making substantial visual changes, use the Product Design plugin's `get-context` skill when the visual source is unclear or no longer matches the current goal. When the user gives durable prototype-specific design feedback, preferences, or decisions, record them in `AGENTS.md`.

When implementing from a selected generated mock, treat that image as the source of truth for layout, component anatomy, density, spacing, color, typography, visible content, and hierarchy.

Build app UI in `src/`. Keep `.openai/hosting.json`, `worker/index.js`, `scripts/prepare-sites-build.mjs`, and `tests/sites-worker.test.mjs` intact so the same local prototype can be handed to Sites. Before a Sites handoff, run `npm run build` and `npm run test:sites`; the build must leave `dist/client/index.html`, `dist/server/index.js`, and `dist/.openai/hosting.json`.
