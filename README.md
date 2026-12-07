<div align="center">

# 研枢 · R&D Nexus

**把客户原话变成可确认的需求，让研发协作有据可查。**

[![CoreMind：已接入](https://img.shields.io/badge/CoreMind-Integrated-2563eb)](#路线图)
[![流程：人工确认](https://img.shields.io/badge/workflow-Human%20review-2f855a)](#已验证的业务流程)
[![文档：中文和英文](https://img.shields.io/badge/docs-%E4%B8%AD%E6%96%87%20%7C%20English-7c3aed)](#english)

需求分析 · 多轮追问 · 证据溯源 · 人工确认 · 会话续办

[项目简介](#项目简介) · [业务流程](#已验证的业务流程) · [设计方向](#设计方向) · [路线图](#路线图) · [CoreMind](https://github.com/Eclipseic1848/CoreMind) · [English](#english)

</div>

## 项目简介

研发工作常常从一句客户反馈开始，经过需求澄清、范围确认、项目计划、研发测试和交付验收。研枢用统一的业务记录把这些环节连起来，让产品、项目、研发和质量人员沿着同一条需求协作。

业务助手帮助员工读材料、补问缺失信息、拟订方案和估算投入。员工可以查看原文与计算依据，修改结果，再把确认后的内容保存为正式业务记录。

首批面向公司内网多人试点。需求分析、人工确认入池、知识与 Skill 复用、项目计划、产品能力与版本规划、日报与工时、项目执行与风险、需求变更影响、测试设计和巡检整改已在隔离环境用 CoreMind 和真实模型验证。

## 已验证的业务流程

1. **分析需求**。输入客户原话或上传资料，通过多轮对话拆分需求，明确范围与验收条件，评估已有产品能力、承接条件及人员、工时和成本。
2. **核对和确认**。逐项查看附件原文、文档位置和估算依据。业务人员可调整分析结果、补充人工计算依据，再确认保存到需求池。
3. **查看与续办**。从需求详情查看客户原话、附件和上次确认的评估。返回原会话继续追问时，新结论可再次人工确认。

## 设计方向

- **业务本体**统一需求、产品版本、任务、测试结果和证据的身份及关系。团队可以沿着一条记录追到当时确认的修订、依据和责任人。
- **可复用的知识与 Skill**来自实际办理过程。资料、案例和做事方法经过业务人员核对后，供后续会话引用。
- **受控的智能体执行**。模型理解意图并提出方案，业务服务校验用户权限、记录状态和适用规则，保存确认结果及办理回执。

## 路线图

| 阶段 | 交付 |
| --- | --- |
| 已验证 | 需求分析、确认入池和原会话续办 |
| 已验证 | [CoreMind](https://github.com/Eclipseic1848/CoreMind) 接入、知识与 Skill 复用、项目计划确认 |
| 已验证 | [产品能力与版本规划](../../issues/3)。需求和目标版本可查看同一份范围规划，正式纳入后可保存并分派项目任务 |
| 已验证 | [日报与工时](../../issues/4)。员工从任务整理并提交日报，经理确认后可从任务回查并对照计划工时 |
| 已验证 | [项目执行与风险](../../issues/5)。经理核对延期和受阻任务，查看原日报与里程碑，确认措施后由指定负责人接手 |
| 已验证 | [协同待办](../../issues/6)。从我的待办查看该岗位的下一步并打开原记录，办理后同步更新 |
| 已验证 | [需求变更影响](../../issues/7)。经理核对新旧验收条件及涉及的任务、用例与交付义务，原审批通过后安排跟进 |
| 已验证 | [测试设计](../../issues/8)。测试经办人核对验收条件并编辑用例，保存后从需求、修订和用例回查对应关系 |
| 已验证 | [版本发布检查](../../issues/9)。从版本查看原发布规则判定的缺项，回查证据并继续评审 |
| 已验证 | [质量巡检整改](../../issues/10)。从巡检发现安排整改与复验，责任人提交证据，经理验收并复核关闭 |
| 已验证 | [交付验收与合同义务](../../issues/11)。从批次核对合同条款、客户签收原件和正式验收量 |
| 工程基础 | [TypeScript 基线](../../issues/31)。交付验收前后端共用核对结果类型，构建先检查类型 |
| 已验证 | [正式工作库与个人账号](../../issues/32)。空库初始化、按岗位开户、业务交接和文件来源回查 |
| 已验证 | [本机 HTTP 部署、备份恢复与多岗位验收](../../issues/33)。从恢复库续办原会话，经办人可从待办交接任务和确认工时 |
| 已验证 | [投入成本核对](../../issues/12)。按当期已确认工时与生效费率核对人工预算，保存结果并回查原记录 |
| 已验证 | [研发价值测算](../../issues/13)。从测算档案核对业务基线、实际数据及版本使用依据，复算后确认归因金额 |
| 已验证 | [人员能力与排期匹配](../../issues/14)。从工作安排核对任务技能、人员评价和同期排期，确认后由经办人回查 |
| 已验证 | [设备与环境调配](../../issues/15)。核对设备校准、同期预约和各时段余量，确认后从原档案领用、归还并回查 |
| 已验证 | [采购准备](../../issues/16)。按明细查看规格、库存登记和供应商询价，编辑申请后沿原流程审批 |
| 已验证 | [成果申报](../../issues/17)。按要求版本定位本案材料和补正通知，核对日期后保存申报待办 |
| 已验证 | [商机与报价准备](../../issues/18)。核对客户范围、方案与成本，编辑报价并按币种和税口径回查测算 |
| 已验证 | [目标跟踪与经营问数](../../issues/19)。查询正式观测，对照目标和同口径期间，回查指标定义与原记录 |
| 已验证 | [本体与数据治理](../../issues/20)。核对术语、来源身份及导入字段冲突，查看影响并从原档案确认映射和回查依据 |
| 后续扩展 | 研发经营分析 |

[本机启动和开发说明](docs/development/开发与运行.md) · [本机部署与恢复](docs/deployment/本机部署与恢复.md) · [建设 Issue](../../issues)

## English

**R&D Nexus is an AI-assisted workspace for R&D teams, designed to keep customer requests, engineering commitments, and delivery outcomes traceable.**

It links requirements, projects, product versions, tests, and delivery records so that teams can work from the same agreed scope and supporting evidence. Assistants help users interpret requests, review documents, and prepare estimates. Staff review the evidence, revise the results, and confirm what should be recorded.

### Validated workflow

1. **Analyze a request.** Enter the customer's wording or attach supporting documents. Refine the scope, acceptance criteria, feasibility, staffing, effort, and cost over multiple turns.
2. **Review and confirm.** Inspect source excerpts and estimation assumptions, edit the proposed results, and save the confirmed items to the requirements backlog.
3. **Trace and continue.** Open a requirement to inspect its original request, attachments, and last confirmed assessment, then resume the original conversation when more work is needed.

### Engineering direction

The business ontology links records and their evidence across workflows. The platform owns business permissions and confirmation. [CoreMind](https://github.com/Eclipseic1848/CoreMind) runs assistant sessions and tool calls. Published knowledge and versioned Skills have been reused in a fresh conversation.

The project planning assistant turns confirmed requirements into reviewable tasks and milestones. Product managers can check existing capabilities, agree on the scope of a target release, and trace that decision from the requirement or the release. Engineers can draft tasks before approval and assign them once the requirement is formally included in the release.

[Local setup and development](docs/development/开发与运行.md) · [Issues](../../issues)

[按功能查看仓库文件及固定路径说明](docs/development/仓库文件归类.md)
