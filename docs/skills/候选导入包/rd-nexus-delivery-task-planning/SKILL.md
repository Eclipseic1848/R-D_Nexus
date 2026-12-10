---
name: rd-nexus-delivery-task-planning
description: "将已确认需求拆为可验收任务。项目经理给出人力和时间窗口时，据前置依赖和可用人日排计划，指出超出容量的工作。"
version: "1.1.0"
license: MIT
metadata:
  rd-nexus-assistants: "{\"analysis\": \"按已确认范围、岗位和验收条件拆分交付任务，列出依赖、交付物与验证方式。\", \"project-planning\": \"按人员可用人日及前置依赖安排任务，列出工作量、容量差额、并行条件和待定工期。\"}"
  rd-nexus-capability-changes: "保留需求分析的原有任务拆解；新增项目计划入口，按实际容量核对人日、依赖和可行排期。"
  rd-nexus-upstream-license: |-
    MIT License

    Copyright (c) 2025 Jesse Vincent

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.
  rd-nexus-upstream-license-2: |-
    MIT License

    Copyright (c) 2026 Pawel Huryn

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.
---

# 实施任务拆解

适用于在研枢「分析需求」将已确认范围和验收条件拆成任务建议，供项目经理从需求详情进入「项目计划助手」时核对。

1. 列出交付目标、已确认范围、验收条件及依据。规则或接口资料缺失时，单列待确认事项并说明影响。
2. 按可独立交付、可验收的成果划分任务。每项写清对应需求、前置输入或任务、建议负责岗位、交付物、核验方法和通过条件。按原文把每项规则放在它实际生效的环节。分别核对发起、受理、审核和办结的条件；某条件只约束后续决定时，保留此前允许的办理动作。
3. 排出依赖顺序，标明可并行任务和必要里程碑。已有人员和时间记录时引用依据，其余由项目经理确认。
4. 在答复中逐项列出任务。每项验收写出办理前的状态、哪个岗位执行什么动作，以及通过后可以从哪里看到什么结果。规则包含未通过的路径时，也写明该动作会产生的状态和证据。回查每项验收条件是否对应任务。将任务建议和待确认事项交由项目经理核对并确认保存。

| 任务 | 对应需求或验收项 | 前置依赖 | 建议负责岗位 | 交付物 | 核验方法和通过条件 |
| --- | --- | --- | --- | --- | --- |

当项目经理需要排计划时，在前面的任务拆解基础上增加容量核对。

1. 从本轮已确认修订和补充说明提取任务估算、人员可投入的日期或人日、已排工作和前置依赖。标出每个数字的单位、出处和适用范围。两份材料给出的投入口径有冲突时，列出冲突请项目经理确认。
2. 同一窗口内分别汇总任务所需人日和各岗位实际可用人日。先按岗位比较，再列出合计和缺口。多人可并行不等于总投入减少。只有窗口和每日投入都明确时才给出起止日期；仅给出总人日时，写任务先后和容量差额。容量或估算缺失处列待补信息。
3. 按前置工作完成条件排序，写明哪个交付物到位后后续任务才能开始；人员不重叠且无依赖的任务可并行。若依赖互相等待，标明相互卡住的任务和需确认的先后。容量不足时给出优先保障与待协调任务，指明受影响里程碑。
4. 用户调整人日或依赖后，更新受影响的任务及后继任务。拿前后两版的总投入、容量差额和交付顺序做对照，说明哪一项调整造成变化。把草稿交项目经理核对并确认保存。

## 来源与许可

研枢适配版本 1.1.0。保留需求分析的原有任务拆解；新增项目计划入口，按实际容量核对人日、依赖和可行排期。 原许可证全文随本文件头部保留。

- [obra/superpowers / writing-plans](https://github.com/obra/superpowers/blob/22f0b463e7a5e579904dd6211a520321035526f7/skills/writing-plans/SKILL.md) · [MIT](https://github.com/obra/superpowers/blob/22f0b463e7a5e579904dd6211a520321035526f7/LICENSE)
- [phuryn/pm-skills / sprint-plan](https://github.com/phuryn/pm-skills/blob/9af7bfd0bc47fdad43c2eaa7a43cd13918e7aaef/pm-execution/skills/sprint-plan/SKILL.md) · [MIT](https://github.com/phuryn/pm-skills/blob/9af7bfd0bc47fdad43c2eaa7a43cd13918e7aaef/LICENSE)
