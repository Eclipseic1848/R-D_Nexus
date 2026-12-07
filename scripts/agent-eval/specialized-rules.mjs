import assert from 'node:assert/strict';
import { applicationFollowUpBasis, draftApplicationFollowUp } from '../../server/applications/application-preparation.ts';
import { feedbackSources, attachFeedback } from '../../server/assistants/feedback-analysis.mjs';
import { governanceFacts } from '../../server/governance/governance-discussion.mjs';
import { procurementEvidence } from '../../server/procurement/procurement-preparation.ts';
import { parseQuoteDraft } from '../../server/sales/quote-preparation.ts';
import { resourceReservationCheck } from '../../server/organization/resource-scheduling.ts';
import { staffingMatch } from '../../server/organization/staffing-match.ts';
import { valueMeasurement } from '../../server/finance/value-measurement.ts';
import { departmentWeeklyView, applyWeeklyEdits } from '../../server/operations/weekly-review.ts';

const row = (id, type, data = {}, flags = {}) => ({ id, type, version: 1, data: { nameZh: id, ...data }, ...flags });
const leader = { id: 'owner', role: 'manager', personId: 'person', managementOrgId: 'department' };
const source = records => ({ records, user: leader, canRead: (_, record) => !record.data.private, canWrite: () => true });
const throws = (status, fn) => assert.throws(fn, { status });

export const ruleSuites = [
  [
    'project.weekly-report',
    ['局部修改', '整段改写', '清空选段', '原文重复', '选区外修改', '重叠修改'],
    ({ title, note }, n) => {
      const original = title + '。完成核对。';
      const edits = [{ original: title, replacement: n === 2 ? '' : note }];
      if (n === 1) edits.push({ original: '完成核对', replacement: '待复核' });
      if (n === 5) edits.push({ original: title + '。', replacement: '复核。' });
      const edit = () => applyWeeklyEdits(n === 3 ? original + title : original, edits, n === 4 ? '完成核对' : '');
      if (n >= 3) return throws(502, edit);
      assert.equal(edit(), (n === 2 ? '' : note) + (n === 1 ? '。待复核。' : '。完成核对。'));
    },
  ],
  [
    'department.weekly-effort',
    ['已确认', '已提交', '已退回', '草稿', '跨部门', '日期格式错误'],
    ({ title, hours, day }, n) => {
      const status = ['已确认', '已提交', '已退回', '草稿'][n] || '已确认';
      const records = [
        row('department', 'OrganizationalUnit'),
        row('person', 'Person', { belongsToOrg: 'department' }),
        row('other', 'OrganizationalUnit'),
        row('state', 'ControlledConcept', { nameZh: status }),
        row('work', 'Task'),
        row('log', 'WorkLog', {
          nameZh: title,
          workAssignee: 'person',
          workFor: 'work',
          reportedDate: day,
          effortValue: hours,
          effortUnit: 'person-hour',
          currentStatus: 'state',
        }),
      ];
      const read = () =>
        departmentWeeklyView({
          ...source(records),
          date: n === 5 ? day + '!' : day,
          organizationId: n === 4 ? 'other' : 'department',
        });
      if (n > 3) return throws(n === 4 ? 403 : 400, read);
      const person = read().people[0];
      for (const [i, key] of ['confirmed', 'submitted', 'returned'].entries()) assert.equal(person[key], i === n ? hours : 0);
    },
  ],
  [
    'staffing.match',
    ['正常排期', '同日安排', '需主管', '零投入', '对象类型错误', '起止倒置'],
    ({ title, hours, day, end }, n) => {
      const records = [
        row('project', 'Project', { ownedBy: 'person' }),
        row('job', 'Task', { nameZh: title, taskInProject: 'project' }),
        row('person', 'Person'),
      ];
      const read = () =>
        staffingMatch({
          ...source(records),
          user: n === 2 ? { ...leader, role: 'member' } : leader,
          query: {
            taskId: n === 4 ? 'project' : 'job',
            start: n === 5 ? end : day,
            end: n === 1 || n === 5 ? day : end,
            hours: n === 3 ? 0 : hours,
          },
        });
      if (n > 1) return throws(n === 2 ? 403 : n === 4 ? 404 : 422, read);
      const reply = read();
      assert.equal(reply.task.title, title);
      assert.ok(reply.candidates.some(c => c.person.id === 'person'));
      assert.ok(reply.conditions.some(c => c.includes('技能')));
    },
  ],
  [
    'resource.schedule',
    ['容量充足', '刚好用尽', '超额', '无效单位', '资源类型错误', '零时长'],
    ({ title, hours, day, end }, n) => {
      const records = [row('resource', n === 4 ? 'Person' : 'Equipment', { nameZh: title }), row('job', 'Task')];
      const data = {
        allocatedResource: 'resource',
        allocatedTo: 'job',
        effectiveFrom: day,
        effectiveTo: n === 5 ? day : end,
        unitCode: n === 3 ? '' : '台',
        quantity: hours,
      };
      const result = resourceReservationCheck(records, data, n === 0 ? hours + 1 : n === 2 ? hours / 2 : hours);
      const fragment = ['', '', '超出确认容量', '单位', '类型不匹配', '起止日期'][n];
      if (fragment)
        assert.ok(
          result.issues.some(x => x.includes(fragment)),
          result.issues.join('、')
        );
      else assert.deepEqual(result.issues, []);
    },
  ],
  [
    'procurement.prepare',
    ['合规询价', '其他物项', '受限询价', '归档询价', '单位缺失', '采购标的缺失'],
    ({ title, hours }, n) => {
      const records = [
        row('item', 'MaterialSpec', { nameZh: title, modelText: title }),
        row('supplier', 'Organization'),
        row(
          'price',
          'PriceRecord',
          {
            priceFor: n === 1 ? 'other' : 'item',
            priceSupplier: 'supplier',
            scopeKey: '采购',
            effectiveFrom: '2020-01-01',
            currency: 'CNY',
            unitCode: n === 4 ? '' : '台',
            unitPrice: hours,
            private: n === 2,
          },
          { archived: n === 3 }
        ),
      ];
      const read = () => procurementEvidence({ ...source(records), itemId: n === 5 ? 'other' : 'item' });
      if (n === 5) return throws(404, read);
      const result = read();
      assert.equal(result.item.title, title);
      assert.equal(
        result.prices.some(price => price.usable),
        n === 0
      );
      if (n >= 1 && n <= 3) assert.equal(result.prices.length, 0);
    },
  ],
  [
    'value.measure',
    ['可读测算', '计价依据受限', '归档测算', '缺失快照', '未知公式', '金额为零'],
    ({ title, hours }, n) => {
      const base = hours * 3,
        actual = hours * 2;
      const records = [
        row('project', 'Project'),
        row('baseline', 'PriceRecord', { private: n === 1 }),
        row(
          'value',
          'ValueCalculation',
          {
            nameZh: title,
            calculationFor: 'project',
            baselinePrice: 'baseline',
            baselineCost: base,
            actualComparableCost: actual,
            incrementalCost: 0,
            calculatedSaving: n === 5 ? 0 : hours,
            inputBindings:
              n === 3 ? undefined : JSON.stringify({ method: n === 4 ? title : '价格差法', quantity: 1, actualQuantity: 1 }),
          },
          { archived: n === 2 }
        ),
      ];
      const read = () => valueMeasurement({ ...source(records), contextId: 'value' });
      if (n === 2) return throws(404, read);
      const result = read();
      assert.equal(result.record.title, title);
      if ([1, 3, 4].includes(n)) assert.equal(result.calculation, null);
      else assert.equal(result.calculation.calculatedSaving, n === 5 ? 0 : hours);
    },
  ],
  [
    'application.follow-up',
    ['按要求选材料', '要求欠材料', '局部修改', '错误材料', '重复选择', '模型遗漏正文'],
    async ({ title, note }, n) => {
      const view = {
        application: { title },
        subject: { id: 'subject', title },
        materials: [{ id: 'material', title: note, evidence: [] }],
        requirements: [{ id: 'rule', title, description: note, evidence: [] }],
        rounds: [],
        conditions: [],
      };
      const pair = { ruleId: 'rule', materialId: n === 3 ? 'other' : 'material' };
      const select = () =>
        applicationFollowUpBasis(view, { ruleId: 'rule', selections: n === 1 ? [] : n === 4 ? [pair, pair] : [pair] });
      if (n === 3 || n === 4) return throws(422, select);
      const basis = select();
      assert.equal(basis.sourceIds.includes('material'), n !== 1);
      const draft = () =>
        draftApplicationFollowUp(view, basis, {
          revision: n === 2 ? { title, description: '原始办理说明', instruction: note } : undefined,
          run: async ({ input }) => {
            assert.equal(input.待办目标, title);
            return { value: n === 2 ? { description: note } : n === 5 ? { title } : { title, description: note } };
          },
        });
      if (n === 5) return assert.rejects(draft, { status: 502 });
      assert.deepEqual(await draft(), { title, description: note });
    },
  ],
  [
    'quote.prepare',
    ['正常明细', '同币种合计', '跨币种', '依据版本已更新', '缺少数量', '不可用成本'],
    ({ title, hours, day, end }, n) => {
      const context = {
        opportunity: { id: 'op', customers: [{ id: 'c' }] },
        pricedItems: [{ id: 'item' }],
        costs: [],
        basisToken: 'base',
      };
      const line = {
        itemId: 'item',
        title,
        quantity: n === 4 ? null : hours,
        unitPrice: 4,
        unitCode: '件',
        currency: 'CNY',
        taxBasis: '不含税',
        note: title,
        costIds: n === 5 ? ['other'] : [],
      };
      const read = () =>
        parseQuoteDraft(
          {
            opportunityId: 'op',
            basisToken: n === 3 ? 'old' : 'base',
            title,
            requestId: 'request',
            start: day,
            end,
            lines: n === 1 || n === 2 ? [line, { ...line, currency: n === 2 ? 'USD' : 'CNY' }] : [line],
          },
          context
        );
      if (n > 2) return throws(n === 3 ? 409 : 422, read);
      assert.deepEqual(
        read().totals.map(t => [t.currency, t.amount]),
        n === 1
          ? [['CNY', 8 * hours]]
          : n === 2
            ? [
                ['CNY', 4 * hours],
                ['USD', 4 * hours],
              ]
            : [['CNY', 4 * hours]]
      );
    },
  ],
  [
    'governance.review',
    ['读导入行', '查看原始值', '不相关记录', '未知发现', '原值与导入值一致', '未保存的新记录'],
    ({ title, note }, n) => {
      const records = [row('p', 'Project', { nameZh: title }), row('other', 'Project')];
      const imported = n === 4 ? title : note;
      const candidate = {
        id: n === 5 ? 'new' : 'p',
        type: 'Project',
        row: 7,
        data: { entityId: n === 5 ? 'new' : 'p', nameZh: imported },
      };
      const fact = governanceFacts(
        records,
        { candidate },
        n === 1 || n === 4 ? { recordId: 'p' } : n === 2 ? { recordId: 'other' } : n === 3 ? { findingId: 'unknown' } : {}
      );
      if (n === 2 || n === 3) return assert.deepEqual(fact.references, []);
      assert.equal(fact.导入行.名称, imported);
      if (n === 1) assert.equal(fact.原始字段[0].字段.nameZh, title);
      if (n === 4) assert.ok(!Object.hasOwn(fact.原始字段[0].字段, 'nameZh'));
      if (n === 5) assert.ok(!fact.references.some(x => x.id === 'new'));
    },
  ],
  [
    'feedback.to-requirement',
    ['单条关联', '多条关联', '重复选择', '重复办理', '错误类型', '混入非编号'],
    ({ title, note }, n) => {
      const records = [
        row('feedback', 'Feedback', { nameZh: title, description: note, convertedToRequirement: n === 3 ? ['requirement'] : [] }),
        row('second', 'Feedback'),
        row('requirement', 'Requirement'),
      ];
      const ids =
        n === 1
          ? ['feedback', 'second']
          : n === 2
            ? ['feedback', 'feedback']
            : n === 4
              ? ['requirement']
              : n === 5
                ? ['feedback', 2]
                : ['feedback'];
      const select = () =>
        feedbackSources(
          ids,
          id => records.find(r => r.id === id),
          () => {}
        );
      if (n > 3) return throws(n === 4 ? 422 : 400, select);
      const linked = attachFeedback(records, select(), 'requirement');
      assert.deepEqual(linked.ids, n === 3 ? [] : n === 1 ? ['feedback', 'second'] : ['feedback']);
      assert.deepEqual(linked.records[0].data.convertedToRequirement, ['requirement']);
    },
  ],
];
