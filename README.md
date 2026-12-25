<div align="center">

# 研枢 · R&D Nexus

**把客户原话变成可确认的需求，让研发协作有据可查。**

[![CoreMind：已接入](https://img.shields.io/badge/CoreMind-Integrated-2563eb)](https://www.npmjs.com/package/coremind-ai)
[![Node.js 版本](https://img.shields.io/badge/Node.js-22.19%2B%20%7C%2024%2B-339933?logo=nodedotjs&logoColor=white)](package.json)
[![流程：人工确认](https://img.shields.io/badge/workflow-Human%20review-2f855a)](#已验证的业务流程)
[![文档：中文和英文](https://img.shields.io/badge/docs-%E4%B8%AD%E6%96%87%20%7C%20English-7c3aed)](#english)
[![MIT 许可证](https://img.shields.io/badge/license-MIT-22c55e)](LICENSE)

需求分析 · 项目计划 · 产品版本 · 测试质量 · 交付验收

[项目简介](#项目简介) · [快速开始](#快速开始) · [业务流程](#已验证的业务流程) · [设计方向](#设计方向) · [路线图](#路线图) · [参与贡献](CONTRIBUTING.md) · [English](#english)

</div>

## 项目简介

研枢是一套面向产品、项目、研发和质量团队的研发协作平台。团队可以从一条客户反馈出发，确认需求和验收条件，安排版本与任务，最后回查测试结果、交付记录和原始依据。

例如，客户希望“每季度末导出一份巡检交接表”。这句话在不同岗位有不同的下一步。

| 角色 | 要弄清的问题 | 在研枢中的操作 |
| --- | --- | --- |
| 需求经办人 | 表格包含哪些字段，按什么条件筛选？ | 对照原文，补充验收条件，确认后存入需求池 |
| 产品与项目负责人 | 现有版本能做多少，剩下的工作交给谁？ | 核对产品能力，确定版本范围，拆分任务并排期 |
| 研发与测试人员 | 改动做到哪一步，如何验证？ | 从任务填报进度，用“导出行数与筛选结果一致”设计用例并记录结果 |
| 交付负责人 | 交付的内容是否符合当时确认的范围？ | 核对需求修订、交付批次和客户验收材料 |

## 快速开始

准备 Git、Node.js 22.19 及以上的 22.x 或 24 及以上版本，以及带有 `pip` 的 Python。CI 使用 Python 3.12。建议在已激活的 Python 虚拟环境中运行以下命令。

```sh
git clone https://github.com/Eclipseic1848/R-D_Nexus.git
cd R-D_Nexus
npm ci
python -m pip install -r requirements.txt
npm run dev
```

打开 [本机预览](http://127.0.0.1:4187/)，用[开发预览账号](docs/development/开发与运行.md#开发预览账号)登录。首次启动时，开发服务会在空的预览库中加载示例数据。先打开 **研发交付 → 需求管理**，从一条需求查看关联记录，再返回列表。前端会将 API 请求转发到本机 4188 端口。

体验智能助手前，请按[开发与运行说明](docs/development/开发与运行.md#本机开发启动方式)配置模型。真实请求可能产生费用。只想验证助手逻辑时，可运行 `npm run eval:agents -- --variants-only`。

[按岗位了解操作](docs/onboarding/按岗位的新手引导.md) · [查找功能代码](docs/development/开发与运行.md#按功能找代码) · [本机部署与恢复](docs/deployment/本机部署与恢复.md)

## 已验证的业务流程

1. **分析需求**。输入客户原话或上传资料，通过多轮对话拆分需求，明确范围与验收条件，评估已有产品能力、承接条件及人员、工时和成本。
2. **核对和确认**。逐项查看附件原文、文档位置和估算依据。业务人员可调整分析结果、补充人工计算依据，再确认保存到需求池。
3. **查看与续办**。从需求详情查看客户原话、附件和上次确认的评估。返回原会话继续追问时，新结论可再次人工确认。

在支持连续对话的助手里，处理记录可以展开查看。生成过程中按 **Enter** 补充当前要求，按 **Ctrl / ⌘ + Enter** 将追问排到本轮之后，按 **Shift + Enter** 换行。引导可能触发重新计算。已进入保存阶段的请求会先完成，再处理后续消息。

## 设计方向

- **业务本体**统一需求、产品版本、任务、测试结果和证据的身份及关系。团队可以沿着一条记录追到当时确认的修订、依据和责任人。
- **可复用的知识与 Skill**来自实际办理过程。资料、案例和做事方法经过业务人员核对后，供后续会话引用。
- **受控的智能体执行**。模型理解意图并提出方案，业务服务校验用户权限、记录状态和适用规则，保存确认结果及办理回执。

## 路线图

首批面向内网多人协作。下表保留各阶段的验证记录和关联工单，方便从一个业务场景找到设计依据。

<details>
<summary>查看业务流程、工程基础与后续方向</summary>

| 阶段 | 交付 |
| --- | --- |
| 已验证 | 需求分析、确认入池和原会话续办 |
| 已验证 | [CoreMind](https://www.npmjs.com/package/coremind-ai) 接入、知识与 Skill 复用、项目计划确认 |
| 已验证 | [产品能力与版本规划](https://github.com/Eclipseic1848/R-D_Nexus/issues/3)。需求和目标版本可查看同一份范围规划，正式纳入后可保存并分派项目任务 |
| 已验证 | [日报与工时](https://github.com/Eclipseic1848/R-D_Nexus/issues/4)。员工从任务整理并提交日报，经理确认后可从任务回查并对照计划工时 |
| 已验证 | [项目执行与风险](https://github.com/Eclipseic1848/R-D_Nexus/issues/5)。经理核对延期和受阻任务，查看原日报与里程碑，确认措施后由指定负责人接手 |
| 已验证 | [协同待办](https://github.com/Eclipseic1848/R-D_Nexus/issues/6)。从我的待办查看该岗位的下一步并打开原记录，办理后同步更新 |
| 已验证 | [需求变更影响](https://github.com/Eclipseic1848/R-D_Nexus/issues/7)。经理核对新旧验收条件及涉及的任务、用例与交付义务，原审批通过后安排跟进 |
| 已验证 | [测试设计](https://github.com/Eclipseic1848/R-D_Nexus/issues/8)。测试经办人核对验收条件并编辑用例，保存后从需求、修订和用例回查对应关系 |
| 已验证 | [版本发布检查](https://github.com/Eclipseic1848/R-D_Nexus/issues/9)。从版本查看原发布规则判定的缺项，回查证据并继续评审 |
| 已验证 | [质量巡检整改](https://github.com/Eclipseic1848/R-D_Nexus/issues/10)。从巡检发现安排整改与复验，责任人提交证据，经理验收并复核关闭 |
| 已验证 | [交付验收与合同义务](https://github.com/Eclipseic1848/R-D_Nexus/issues/11)。从批次核对合同条款、客户签收原件和正式验收量 |
| 工程基础 | [TypeScript 基线](https://github.com/Eclipseic1848/R-D_Nexus/issues/31)。交付验收前后端共用核对结果类型，构建先检查类型 |
| 已验证 | [正式工作库与个人账号](https://github.com/Eclipseic1848/R-D_Nexus/issues/32)。空库初始化、按岗位开户、业务交接和文件来源回查 |
| 已验证 | [本机 HTTP 部署、备份恢复与多岗位验收](https://github.com/Eclipseic1848/R-D_Nexus/issues/33)。从恢复库续办原会话，经办人可从待办交接任务和确认工时 |
| 已验证 | [投入成本核对](https://github.com/Eclipseic1848/R-D_Nexus/issues/12)。按当期已确认工时与生效费率核对人工预算，保存结果并回查原记录 |
| 已验证 | [研发价值测算](https://github.com/Eclipseic1848/R-D_Nexus/issues/13)。从测算档案核对业务基线、实际数据及版本使用依据，复算后确认归因金额 |
| 已验证 | [人员能力与排期匹配](https://github.com/Eclipseic1848/R-D_Nexus/issues/14)。从工作安排核对任务技能、人员评价和同期排期，确认后由经办人回查 |
| 已验证 | [设备与环境调配](https://github.com/Eclipseic1848/R-D_Nexus/issues/15)。核对设备校准、同期预约和各时段余量，确认后从原档案领用、归还并回查 |
| 已验证 | [采购准备](https://github.com/Eclipseic1848/R-D_Nexus/issues/16)。按明细查看规格、库存登记和供应商询价，编辑申请后沿原流程审批 |
| 已验证 | [成果申报](https://github.com/Eclipseic1848/R-D_Nexus/issues/17)。按要求版本定位本案材料和补正通知，核对日期后保存申报待办 |
| 已验证 | [商机与报价准备](https://github.com/Eclipseic1848/R-D_Nexus/issues/18)。核对客户范围、方案与成本，编辑报价并按币种和税口径回查测算 |
| 已验证 | [目标跟踪与经营问数](https://github.com/Eclipseic1848/R-D_Nexus/issues/19)。查询正式观测，对照目标和同口径期间，回查指标定义与原记录 |
| 已验证 | [本体与数据治理](https://github.com/Eclipseic1848/R-D_Nexus/issues/20)。核对术语、来源身份及导入字段冲突，查看影响并从原档案确认映射和回查依据 |
| 后续扩展 | 研发经营分析 |

</details>

## 文档与社区

| 我想… | 从这里开始 |
| --- | --- |
| 理解产品和代码 | [产品设计](docs/development/产品设计约定.md) · [仓库结构](docs/development/仓库文件归类.md) · [助手任务与扩展](docs/assistants/助手任务类型与扩展.md) |
| 提交改进 | [已有议题](https://github.com/Eclipseic1848/R-D_Nexus/issues) · [贡献指南](CONTRIBUTING.md) · [行为准则](CODE_OF_CONDUCT.md) |
| 报告安全问题 | 阅读[安全策略](SECURITY.md)，通过[私密报告入口](https://github.com/Eclipseic1848/R-D_Nexus/security/advisories/new)联系维护者 |
| 复用代码 | 查看 [MIT 许可证](LICENSE)。第三方依赖和[导入的技能](docs/skills/候选导入包)沿用各自的许可与署名 |

## English

**R&D Nexus is an AI-assisted workspace for R&D teams, designed to keep customer requests, engineering commitments, and delivery outcomes traceable.**

It links requirements, projects, product versions, tests, and delivery records so that teams can work from the same agreed scope and supporting evidence. Assistants help users interpret requests, review documents, and prepare estimates. Staff review the evidence, revise the results, and confirm what should be recorded.

### Validated workflow

1. **Analyze a request.** Enter the customer's wording or attach supporting documents. Refine the scope, acceptance criteria, feasibility, staffing, effort, and cost over multiple turns.
2. **Review and confirm.** Inspect source excerpts and estimation assumptions, edit the proposed results, and save the confirmed items to the requirements backlog.
3. **Trace and continue.** Open a requirement to inspect its original request, attachments, and last confirmed assessment, then resume the original conversation when more work is needed.

### Engineering direction

The business ontology links records and their evidence across workflows. The platform enforces permissions and records approvals. [CoreMind](https://www.npmjs.com/package/coremind-ai) runs assistant sessions and tool calls. Teams can reuse published knowledge and versioned Skills across conversations.

The project planning assistant turns confirmed requirements into reviewable tasks and milestones. Product managers can check existing capabilities, agree on the scope of a target release, and trace that decision from the requirement or the release. Engineers can draft tasks before approval and assign them once the requirement is formally included in the release.

### Run locally

Use Node.js 22.x from 22.19 onward or Node.js 24 or later, and an active Python environment. CI uses Python 3.12. Follow the [setup commands](#快速开始), open the [local workspace](http://127.0.0.1:4187/) and sign in with a [preview account](docs/development/开发与运行.md#开发预览账号). Live assistant requests require a configured model and may incur charges.

[Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Security](SECURITY.md) · [MIT license](LICENSE) · [Issues](https://github.com/Eclipseic1848/R-D_Nexus/issues)
