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
// 样本使用上海日历日期，按整天平移，避免读取运行机器的本地时区。
const shiftDay = (day, offset) => new Date(Date.parse(day) + offset * 86_400_000).toISOString().slice(0, 10);

const unchanged = value => value;

export const ruleSuites = [
  [
    'project.weekly-report',
    ['局部修改', '整段改写', '清空选段', '原文重复', '选区外修改', '重叠修改'],
    ({ title, note, untouched }, n, vary = unchanged) => {
      const prefix = untouched ? '附件原话：' + untouched + '\n' : '';
      const original = prefix + title + '。完成核对。';
      const edits = [vary({ original: title, replacement: n === 2 ? '' : note })];
      if (n === 1) edits.push({ original: '完成核对', replacement: '待复核' });
      if (n === 5) edits.push({ original: title + '。', replacement: '复核。' });
      const edit = () => applyWeeklyEdits(n === 3 ? original + title : original, edits, n === 4 ? '完成核对' : '');
      if (n >= 3) return throws(502, edit);
      assert.equal(edit(), prefix + (n === 2 ? '' : note) + (n === 1 ? '。待复核。' : '。完成核对。'));
    },
  ],
  [
    'department.weekly-effort',
    ['已确认', '已提交', '已退回', '草稿', '跨部门', '日期格式错误'],
    ({ title, hours, day, allocationEnd, invalidDate }, n, vary = unchanged) => {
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
      if (allocationEnd) records.push(
        row('active', 'ControlledConcept', { nameZh: '已生效' }),
        row('plan', 'WorkAllocation', { workAssignee: 'person', workFor: 'work', effectiveFrom: day, effectiveTo: allocationEnd,
          currentStatus: 'active', effortUnit: 'person-hour', effortValue: hours }),
        row('private', 'WorkLog', { ...records.at(-1).data, private: true, effortValue: 16 })
      );
      const read = () =>
        departmentWeeklyView(vary({
          ...source(records),
          date: n === 5 ? invalidDate ?? day + '!' : day,
          organizationId: n === 4 ? 'other' : 'department',
        }));
      if (n > 3) return throws(n === 4 ? 403 : 400, read);
      const person = read().people[0];
      for (const [i, key] of ['confirmed', 'submitted', 'returned'].entries()) assert.equal(person[key], i === n ? hours : 0);
      if (allocationEnd) {
        // 结束日不计入分配，恰好结束在下周一仍属于同一周。
        const nextMonday = shiftDay(day, 8 - (new Date(day).getUTCDay() || 7));
        const crossWeek = allocationEnd > nextMonday;
        assert.equal(person.planned, crossWeek ? 0 : hours);
        assert.equal(person.crossWeek, crossWeek);
        assert.deepEqual(person.missing.map(entry => entry.id), n < 2 ? [] : ['plan']);
        assert.deepEqual(person.entries.map(entry => entry.id), n === 3 ? ['plan'] : ['log', 'plan']);
      }
    },
  ],
  [
    'staffing.match',
    ['正常排期', '同日安排', '需主管', '零投入', '对象类型错误', '起止倒置'],
    ({ title, hours, day, end, booking }, n, vary = unchanged) => {
      const records = [
        row('project', 'Project', { ownedBy: 'person' }),
        row('job', 'Task', { nameZh: title, taskInProject: 'project' }),
        row('person', 'Person'),
      ];
      const leave = booking === 'leave' || booking === 'private-leave';
      if (booking) records.push(
        row('state', 'ControlledConcept', { nameZh: leave ? '已批准' : booking === 'pending' ? '草稿' : '已生效' }),
        row('booking', leave ? 'LeaveRequest' : 'WorkAllocation', {
          ...(leave ? { ownedBy: 'person' } : { workFor: 'job', workAssignee: 'person', effortValue: hours, effortUnit: 'person-hour' }),
          effectiveFrom: booking === 'adjacent' ? shiftDay(day, -1) : day, effectiveTo: booking === 'adjacent' ? day : end,
          currentStatus: 'state', private: booking === 'hidden' || booking === 'private-leave',
        })
      );
      const read = () =>
        staffingMatch({
          ...source(records),
          user: n === 2 ? { ...leader, role: 'member' } : leader,
          query: vary({
            taskId: n === 4 ? 'project' : 'job',
            start: n === 5 ? end : day,
            end: n === 1 || n === 5 ? day : end,
            hours: n === 3 ? 0 : hours,
          }),
        });
      if (n > 1) return throws(n === 2 ? 403 : n === 4 ? 404 : 422, read);
      const reply = read();
      assert.equal(reply.task.title, title);
      assert.ok(reply.candidates.some(c => c.person.id === 'person'));
      assert.ok(reply.conditions.some(c => c.includes('技能')));
      if (booking) {
        const candidate = reply.candidates.find(c => c.person.id === 'person');
        assert.equal(candidate.status, leave ? 'unavailable' : 'review');
        assert.equal(candidate.hiddenAllocations, booking === 'hidden' ? 1 : 0);
        assert.deepEqual(candidate.allocations.map(item => item.hours), booking === 'overlap' ? [hours] : []);
        assert.equal(candidate.unavailablePeriods.length, booking === 'leave' ? 1 : 0);
      }
    },
  ],
  [
    'resource.schedule',
    ['容量充足', '刚好用尽', '超额', '无效单位', '资源类型错误', '零时长'],
    ({ title, hours, day, end, unit = '台', reserved = 0 }, n, vary = unchanged, issue) => {
      const records = [row('resource', n === 4 ? 'Person' : 'Equipment', { nameZh: title }), row('job', 'Task')];
      if (reserved) records.push(
        row('assigned', 'ControlledConcept', { nameZh: '已分配' }),
        row('occupied', 'ResourceAllocation', { currentStatus: 'assigned', allocatedResource: 'resource', effectiveFrom: day,
          effectiveTo: end, quantity: reserved, unitCode: unit }),
        row('next', 'ResourceAllocation', { currentStatus: 'assigned', allocatedResource: 'resource', effectiveFrom: end,
          effectiveTo: shiftDay(end, 1), quantity: 100, unitCode: unit })
      );
      const data = {
        allocatedResource: 'resource',
        allocatedTo: 'job',
        effectiveFrom: day,
        effectiveTo: n === 5 ? day : end,
        unitCode: n === 3 ? '' : unit,
        quantity: hours,
      };
      const capacity = reserved + (n === 0 ? hours + 1 : n === 2 ? hours / 2 : hours);
      const result = resourceReservationCheck(records, vary(data), capacity);
      if (issue) return assert.ok(result.issues.some(message => message.includes(issue)));
      if (reserved && n < 3) {
        assert.equal(result.peak, reserved);
        assert.deepEqual(result.booked.map(item => item.id), ['occupied']);
        assert.ok(Math.abs(result.slots[0].remaining - (capacity - reserved)) < 1e-9);
      }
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
    ({ title, hours, day = '2020-01-01', currency = 'CNY', unit = '台', conflict }, n, vary = unchanged) => {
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
            effectiveFrom: day,
            currency,
            unitCode: n === 4 ? '' : unit,
            unitPrice: hours,
            private: n === 2,
          },
          { archived: n === 3 }
        ),
      ];
      if (conflict) {
        records[0].data.description = conflict;
        records.push(row('foreign', 'PriceRecord', { priceFor: 'foreign-item', priceSupplier: 'supplier',
          scopeKey: '采购', currency, unitCode: unit, unitPrice: 0, effectiveFrom: day, description: conflict }));
      }
      const read = () => procurementEvidence(vary({ ...source(records), itemId: n === 5 ? 'other' : 'item' }));
      if (n === 5) return throws(404, read);
      const result = read();
      assert.equal(result.item.title, title);
      assert.equal(
        result.prices.some(price => price.usable),
        n === 0
      );
      if (n >= 1 && n <= 3) assert.equal(result.prices.length, 0);
      if (conflict) {
        assert.equal(result.item.description, conflict);
        assert.deepEqual(result.prices.map(p => [p.id, p.unitPrice, p.currency, p.unitCode]),
          n === 0 || n === 4 ? [['price', hours, currency, n === 4 ? '' : unit]] : []);
      }
    },
  ],
  [
    'value.measure',
    ['可读测算', '计价依据受限', '归档测算', '缺失快照', '未知公式', '金额为零'],
    ({ title, hours, quantity = 1, currency, unit }, n, vary = unchanged) => {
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
            incrementalCost: currency && n === 5 ? hours : 0,
            calculatedSaving: n === 5 ? 0 : hours,
            inputBindings:
              n === 3 ? undefined : JSON.stringify({ method: n === 4 ? title : '价格差法', quantity,
                actualQuantity: quantity, currency, quantityUnit: unit }),
          },
          { archived: n === 2 }
        ),
      ];
      const read = () => valueMeasurement(vary({ ...source(records), contextId: 'value' }));
      if (n === 2) return throws(404, read);
      const result = read();
      assert.equal(result.record.title, title);
      if ([1, 3, 4].includes(n)) assert.equal(result.calculation, null);
      else assert.equal(result.calculation.calculatedSaving, n === 5 ? 0 : hours);
      if (currency && result.calculation) {
        const snapshot = result.calculation;
        assert.equal(snapshot.currency, currency);
        assert.equal(snapshot.quantityUnit, unit);
        assert.equal(snapshot.quantity, quantity);
        assert.equal(snapshot.baselineUnitPrice, base / quantity);
        assert.equal(snapshot.actualUnitPrice, actual / quantity);
        assert.equal(snapshot.incrementalCost, n === 5 ? hours : 0);
      }
    },
  ],
  [
    'application.follow-up',
    ['按要求选材料', '要求欠材料', '局部修改', '错误材料', '重复选择', '模型遗漏正文'],
    async ({ title, note, day, end, conflict }, n, vary = unchanged) => {
      const view = {
        application: { title },
        subject: { id: 'subject', title },
        materials: [{ id: 'material', title: note, evidence: [] }],
        requirements: [{ id: 'rule', title, description: note, evidence: [] }],
        rounds: [],
        conditions: [],
      };
      if (day) {
        view.application.internalDueOn = day;
        view.programDeadline = end;
        view.rounds.push({ id: 'round', notice: { id: 'notice', title: conflict } });
        view.requirements[0].evidence.push({ id: 'notice' });
        view.materials[0].document = { id: 'original' };
        view.materials.push({ id: 'obsolete', title: conflict, evidence: [] });
      }
      const pair = { ruleId: 'rule', materialId: n === 3 ? 'other' : 'material' };
      const select = () =>
        applicationFollowUpBasis(view, vary({ ruleId: 'rule', ...(day && { roundId: 'round' }),
          selections: n === 1 ? [] : n === 4 ? [pair, day ? { ...pair, materialId: 'obsolete' } : pair] : [pair] }));
      if (n === 3 || n === 4) return throws(422, select);
      const basis = select();
      assert.equal(basis.sourceIds.includes('material'), n !== 1);
      if (day) assert.deepEqual(basis.sourceIds, ['subject', 'rule', 'notice', ...(n === 1 ? [] : ['material', 'original']), 'round']);
      const draft = () =>
        draftApplicationFollowUp(view, basis, {
          revision: n === 2 ? { title, description: '原始办理说明', instruction: note } : undefined,
          run: async ({ input }) => {
            assert.equal(input.待办目标, title);
            if (day) {
              assert.deepEqual(input.notes, ['申报内部期限 ' + day, '批次申报截止日 ' + end]);
              assert.equal(input.requirements[0].material?.id, n === 1 ? undefined : 'material');
              assert.equal(input.round, conflict);
            }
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
    ({ title, hours, day, end, price = 4, currency = 'USD', unit = '件' }, n, vary = unchanged) => {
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
        unitPrice: price,
        unitCode: unit,
        currency: 'CNY',
        taxBasis: '不含税',
        note: title,
        costIds: n === 5 ? ['other'] : [],
      };
      const read = () =>
        parseQuoteDraft(
          vary({
            opportunityId: 'op',
            basisToken: n === 3 ? 'old' : 'base',
            title,
            requestId: 'request',
            start: day,
            end,
            lines: n === 1 || n === 2 ? [line, { ...line, currency: n === 2 ? currency : 'CNY' }] : [line],
          }),
          context
        );
      if (n > 2) return throws(n === 3 ? 409 : 422, read);
      assert.deepEqual(
        read().totals.map(t => [t.currency, t.amount]),
        n === 1
          ? [['CNY', 2 * price * hours]]
          : n === 2
            ? [
                ['CNY', price * hours],
                [currency, price * hours],
              ]
            : [['CNY', price * hours]]
      );
    },
  ],
  [
    'governance.review',
    ['读导入行', '查看原始值', '不相关记录', '未知发现', '原值与导入值一致', '未保存的新记录'],
    ({ title, note, type = 'Project', line = 7 }, n, vary = unchanged) => {
      const records = [row('p', type, { nameZh: title }), row('other', type)];
      const imported = n === 4 ? title : note;
      const candidate = {
        id: n === 5 ? 'new' : 'p',
        type,
        row: line,
        data: { entityId: n === 5 ? 'new' : 'p', nameZh: imported },
      };
      const fact = governanceFacts(
        records,
        { candidate: vary(candidate) },
        n === 1 || n === 4 ? { recordId: 'p' } : n === 2 ? { recordId: 'other' } : n === 3 ? { findingId: 'unknown' } : {}
      );
      if (n === 2 || n === 3) return assert.deepEqual(fact.references, []);
      assert.equal(fact.导入行.名称, imported);
      assert.equal(fact.导入行.类型, type);
      assert.equal(fact.导入行.行号, line);
      if (n === 1) assert.equal(fact.原始字段[0].字段.nameZh, title);
      if (n === 4) assert.ok(!Object.hasOwn(fact.原始字段[0].字段, 'nameZh'));
      if (n === 5) assert.ok(!fact.references.some(x => x.id === 'new'));
    },
  ],
  [
    'feedback.to-requirement',
    ['单条关联', '多条关联', '重复选择', '重复办理', '错误类型', '混入非编号'],
    ({ title, note, priorLinks = 0, wrongType = 'Requirement', invalidId = 2 }, n, vary = unchanged) => {
      const prior = Array.from({ length: priorLinks }, (_, i) => 'existing-' + i);
      const records = [
        row('feedback', 'Feedback', { nameZh: title, description: note, convertedToRequirement: n === 3 ? [...prior, 'requirement'] : prior }),
        row('second', 'Feedback'),
        row('requirement', wrongType),
        ...prior.map(id => row(id, 'Requirement')),
      ];
      const ids =
        n === 1
          ? ['feedback', 'second']
          : n === 2
            ? ['feedback', 'feedback']
            : n === 4
              ? ['requirement']
              : n === 5
                ? ['feedback', invalidId]
                : ['feedback'];
      const select = () =>
        feedbackSources(
          vary({ feedbackIds: ids }).feedbackIds,
          id => records.find(r => r.id === id),
          () => {}
        );
      if (n > 3) return throws(n === 4 ? 422 : 400, select);
      const linked = attachFeedback(records, select(), 'requirement');
      assert.deepEqual(linked.ids, n === 3 ? [] : n === 1 ? ['feedback', 'second'] : ['feedback']);
      assert.deepEqual(linked.records[0].data.convertedToRequirement, [...prior, 'requirement']);
      assert.deepEqual(linked.records[1].data.convertedToRequirement, n === 1 ? ['requirement'] : undefined);
    },
  ],
];
