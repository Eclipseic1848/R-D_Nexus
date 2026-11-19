<div align="center">

# 研枢 · R&D Nexus

**把客户原话变成可确认的需求，让研发协作有据可查。**

[![状态：原型已验证](https://img.shields.io/badge/status-Prototype%20validated-d97706)](#原型已验证的流程)
[![CoreMind：计划接入](https://img.shields.io/badge/CoreMind-Integration%20planned-2563eb)](#路线图)
[![流程：人工确认](https://img.shields.io/badge/workflow-Human%20review-2f855a)](#原型已验证的流程)
[![文档：中文和英文](https://img.shields.io/badge/docs-%E4%B8%AD%E6%96%87%20%7C%20English-7c3aed)](#english)

需求分析 · 多轮追问 · 证据溯源 · 人工确认 · 会话续办

[项目简介](#项目简介) · [原型流程](#原型已验证的流程) · [设计方向](#设计方向) · [路线图](#路线图) · [CoreMind](https://github.com/Eclipseic1848/CoreMind) · [English](#english)

</div>

## 项目简介

研发工作常常从一句客户反馈开始，经过需求澄清、范围确认、项目计划、研发测试和交付验收。研枢用统一的业务记录把这些环节连起来，让产品、项目、研发和质量人员沿着同一条需求协作。

业务助手帮助员工读材料、补问缺失信息、拟订方案和估算投入。员工可以查看原文与计算依据，修改结果，再把确认后的内容保存为正式业务记录。

> **当前阶段**已走通需求分析、人工确认入池和会话续办。CoreMind 接入、知识与 Skill 复用、项目计划助手列在建设路线图中。

## 原型已验证的流程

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
| 已验证原型 | 需求分析、多轮追问、依据查看、人工确认入池和原会话续办 |
| 当前规划 | 将需求分析接入 [CoreMind](https://github.com/Eclipseic1848/CoreMind)，验证运行恢复、工具调用及现有业务流程 |
| 下一步 | 让确认过的知识与 Skill 在新需求中复用，从需求详情发起项目计划，生成可确认的任务与里程碑 |
| 后续扩展 | 产品与版本规划、需求变更影响、测试与发布检查、交付验收、工作填报及研发经营分析 |

本仓库当前提供产品介绍与路线图。

## English

**R&D Nexus is an AI-assisted workspace for R&D teams, designed to keep customer requests, engineering commitments, and delivery outcomes traceable.**

It links requirements, projects, product versions, tests, and delivery records so that teams can work from the same agreed scope and supporting evidence. Assistants help users interpret requests, review documents, and prepare estimates. Staff review the evidence, revise the results, and confirm what should be recorded.

### Validated prototype workflow

1. **Analyze a request.** Enter the customer's wording or attach supporting documents. Refine the scope, acceptance criteria, feasibility, staffing, effort, and cost over multiple turns.
2. **Review and confirm.** Inspect source excerpts and estimation assumptions, edit the proposed results, and save the confirmed items to the requirements backlog.
3. **Trace and continue.** Open a requirement to inspect its original request, attachments, and last confirmed assessment, then resume the original conversation when more work is needed.

### Engineering direction

The business ontology links records and their evidence across workflows. The platform owns business permissions and confirmation. [CoreMind](https://github.com/Eclipseic1848/CoreMind) is the planned runtime for assistant execution, session recovery, and tool calls. Reviewed knowledge and versioned Skills will carry forward reusable facts and methods.

The next milestones are CoreMind integration, reuse of reviewed knowledge and Skills in a fresh conversation, and a project planning assistant that turns confirmed requirements into tasks and milestones for review.

This repository currently contains the product overview and roadmap.
