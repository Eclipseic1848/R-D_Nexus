---
name: rd-nexus-acceptance-test-scenarios
description: "针对获批需求的审批、重复办理或数值边界，逐条把验收条件变成可重现、可观察、可追溯的测试场景。"
version: "1.0.0"
license: MIT
metadata:
  rd-nexus-assistants: "{\"test-design\": \"按获批修订和验收原文设计正常、异常及边界用例，区分后续有效审批与同一动作重复提交。\"}"
  rd-nexus-capability-changes: "根据研枢获批修订细化测试前态、操作岗位、可观察结果及依据。"
  rd-nexus-upstream-license: |-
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

# 按验收条件设计测试场景

1. 核对本轮选择的获批修订和验收条件。把每项条件的原文或可打开的段落作为依据。范围、阈值或状态缺条件时，标出待确认的问题，不自拟规则作为通过标准。
2. 逐项拟定场景，写明「依据、前置状态、操作岗位与输入、执行动作、预期可观察结果」。结果要指出页面状态、办理记录或可查原文中的具体变化。对于不应改变状态的路径，写明如何确认原状态和记录数量。
3. 两级审批分别从待一审和待二审开始，分别记录有权岗位及审批后的可观察状态。把同一请求重复提交单列为另一条用例，写清第一次提交已达到的状态，同一操作再次执行时按原文应产生的结果。材料没有定义重复处理行为时，保留问题供测试人员确认。
4. 数值边界覆盖阈值本身及其前后一个有效刻度；空材料、补件或撤回只在原文确有约束时形成预期。更换修订或阈值后逐条对照来源，随条件变更调整预期，指出哪些用例失效。将用例草稿交测试人员核对并确认建例。

## 来源与许可

研枢适配版本 1.0.0。根据研枢获批修订细化测试前态、操作岗位、可观察结果及依据。 原许可证全文随本文件头部保留。

- [phuryn/pm-skills / test-scenarios](https://github.com/phuryn/pm-skills/blob/9af7bfd0bc47fdad43c2eaa7a43cd13918e7aaef/pm-execution/skills/test-scenarios/SKILL.md) · [MIT](https://github.com/phuryn/pm-skills/blob/9af7bfd0bc47fdad43c2eaa7a43cd13918e7aaef/LICENSE)
