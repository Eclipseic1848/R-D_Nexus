import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createAnalysisLearning } from '../../server/requirements/analysis-learning.mjs';
import { answerIndicatorInquiry } from '../../server/operations/indicator-answer.ts';
import { createPersonalMemory } from '../../server/memory/personal-memory.ts';
import { createProductVersionPlanningWorkspace } from '../../server/products/product-version-planning.mjs';
import { generateProjectPlan } from '../../server/projects/project-planning.mjs';
import { analyzeRequirement } from '../../server/requirements/requirement-analysis.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { openStore } from '../../server/storage/store.mjs';
import { createWence } from '../../server/wence/wence.ts';
import { createWorkReportWorkspace } from '../../server/work-reports/work-report.mjs';
import { answerWorkbench } from '../../server/workbench/workbench.ts';
import { createWorkbenchTools } from '../../server/workbench/workbench-tools.ts';
import { inMemoryTestBackend } from '../../tests/fixtures/memory-backend.mjs';

const manager = { id: 'manager', role: 'manager', personId: 'PERSON-ZHOU' };
const row = (id, type, data = {}) => ({ id, type, version: 1, data: { entityId: id, nameZh: id, ...data } });

const unchanged = value => value;

export function modelSuites() {
  const store = openStore(':memory:', seedRecords, randomBytes(18).toString('hex'));
  const members = store.records();
  const original = members.find(r => r.id === 'VER-012');
  const draft = members.find(r => r.type === 'ControlledConcept' && r.data.nameZh === '草稿').id;
  const published = members.find(r => r.type === 'ControlledConcept' && r.data.nameZh === '已发布').id;
  store.save([
    { ...original, data: { ...original.data, currentStatus: published } },
    {
      ...original,
      id: 'eval-target',
      data: { ...original.data, entityId: 'eval-target', nameZh: '验收待规划版本', currentStatus: draft },
    },
  ]);
  const versionWorkspace = createProductVersionPlanningWorkspace({
    store,
    canRead: (_, r) => !!r,
    canWrite: () => true,
    digest: value => createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    requirementContext: (_, id) => ({
      source: { requirement: { id, title: '评估需求' }, revision: { id: 'REV-017-2', title: '已审查范围' } },
    }),
  });
  const reportWorkspace = createWorkReportWorkspace({ store, canRead: () => true, canWrite: () => true });
  const suites = [
    [
      'personal-memory.manage',
      ['更正后召回新版本', '重复保存与冲突更正', '长度上限与越界', '缺少内容和错误类型', '跨账号办理与召回', '过期撤回与遗忘', '业务事实不能存为偏好'],
      async ({ title, note, hours, fact, fill = '字' }, n, vary = unchanged) => {
        const backend = inMemoryTestBackend();
        const memory = createPersonalMemory(store.db, backend);
        const owner = 'member', other = 'manager', text = '先列出' + title + '事项', revised = '列表之后' + note;
        // 每个变体有独立索引，业务库在用例结束后恢复到进入时的状态。
        store.db.exec('SAVEPOINT memory_case');
        try {
          const { savedPreferenceId: id } = await memory.savePreference(owner, text);
          const update = value => memory.apply(owner, vary({ action: 'update', id, text: value }));
          let expected = [text];
          if (n === 0) {
            await update(revised);
            assert.equal(memory.list(owner)[0].id, id);
            expected = [revised];
          } else if (n === 1) {
            assert.equal((await memory.savePreference(owner, text + '！')).savedPreferenceId, id);
            assert.equal(memory.list(owner).length, 1);
            const second = await memory.savePreference(owner, revised);
            await assert.rejects(update(revised), { status: 409 });
            assert.equal(memory.list(owner).find(item => item.id === second.savedPreferenceId)?.text, revised);
            expected.push(revised);
          } else if (n === 2) {
            const limit = text.padEnd(299, fill) + '字';
            await update(limit);
            await assert.rejects(update(limit + '字'), { status: 400 });
            expected = [limit];
          } else if (n === 3) {
            for (const value of [undefined, [note], { text: note }]) await assert.rejects(update(value), { status: 400 });
          } else if (n === 4) {
            await memory.savePreference(other, revised);
            await assert.rejects(memory.apply(other, { action: 'update', id, text: revised }), { status: 404 });
            await assert.rejects(memory.apply(other, { action: 'remove', id }), { status: 404 });
            assert.deepEqual(await memory.recalledPreferences(other, title), [revised]);
          } else if (n === 5) {
            await update(revised);
            await assert.rejects(memory.forgetPreference(owner, id, text), { status: 409 });
            assert.deepEqual(await memory.recalledPreferences(owner, title), [revised]);
            await memory.forgetPreference(owner, id, revised);
            assert.deepEqual(await backend.recall(backend.bank('personal', owner), revised, [id]), []);
            expected = [];
          } else {
            await assert.rejects(update(title + '的' + (fact || '预算是') + hours + (fact === '工时为' ? '人时' : '万元')), { status: 400 });
          }
          assert.deepEqual(memory.list(owner).map(item => item.text).sort(), [...expected].sort());
          assert.deepEqual((await memory.recalledPreferences(owner, title)).sort(), [...expected].sort());
        } finally { store.db.exec('ROLLBACK TO memory_case; RELEASE memory_case'); }
      },
    ],
    [
      'workbench',
      ['读取可见档案', '带上下文', '历史追问', '未知来源', '无法核对的结果', '历史格式错误'],
      async ({ title, note, day, conflict, invalidRole = 'tool' }, n, vary = unchanged) => {
        const desk = { today: day, items: [], reminders: [] },
          records = [row('visible', 'Task', { nameZh: title })];
        const context = { ...createWorkbenchTools({ desk, records }), today: day, visibleIds: new Set(['visible']) };
        const question = {
          message: note,
          ...(conflict && { history: [{ role: 'assistant', message: conflict, itemIds: ['revoked'] }] }),
          ...(n === 1 && { contextId: 'visible' }),
          ...(n === 5 && { history: [{ role: invalidRole, message: title }] }),
        };
        if (n === 2) question.history = [...(question.history ?? []), { role: 'user', message: title }];
        const run = async ({ tools, input }) => {
          assert.equal(input.今日, day);
          if (conflict) assert.ok(!input.对话.some(turn => turn.message === conflict));
          if (n === 1) assert.equal(input.当前业务记录, 'visible');
          if (n === 2) assert.equal(input.对话.at(-1).message, title);
          const result = await tools
            .find(item => item.name === 'read_business_record')
            .execute({ id: n === 3 ? 'missing' : 'visible' });
          if (n === 3) assert.deepEqual(result, { found: false });
          else assert.equal(result.record.title, title);
          return {
            value: {
              message: n === 4 ? null : note,
              reportIntent: 'none',
              itemIds: n === 3 ? ['missing'] : ['visible'],
              linkIds: [],
            },
          };
        };
        const answer = () => answerWorkbench(vary(question), context, { run, intentRun: async () => ({ value: {
          scope: 'ordinary', needsBusinessReply: true, documentMode: 'business',
        } }) });
        if (n >= 4) return assert.rejects(answer, { status: n === 4 ? 502 : 400 });
        const result = await answer();
        assert.equal(result.message, note);
        assert.deepEqual(result.itemIds, n === 3 ? [] : ['visible']);
      },
    ],
    [
      'wence',
      [
        '中心问策',
        '历史续问',
        '同请求重试',
        '无对应中心',
        '请求标识类型错误',
        '模型没有答复',
        '查询可见项目原件',
        '岗位工具仅核对可见提测单',
      ],
      async ({ title, note, conflict, invalidId = 13 }, n, vary = unchanged) => {
        const messages = new Map();
        const records = [
          row('center', 'OrganizationalUnit', { nameZh: '研发中心' }),
          row('project', 'Project', { nameZh: title, belongsToOrg: 'center' }),
          row('external-test', 'TestRequest', { nameZh: note, belongsToOrg: 'external' }),
          ...(conflict ? [row('external-project', 'Project', { nameZh: title, description: conflict, belongsToOrg: 'external' })] : []),
        ];
        let calls = 0;
        const wence = createWence({
          store: { thread: (_, id) => messages.get(id), saveThread: (_, t) => messages.set(t.id, t) },
          user: () => ({
            user: manager,
            records: n === 3 ? (conflict ? records.slice(1) : []) : records,
            profile:
              n === 7 ? { role: 'quality', label: '测试部', organizationId: 'center' } : { role: 'center', label: '研发中心' },
            canRead: () => true,
          }),
          run: async ({ input, tools }) => {
            calls++;
            assert.ok([title, note].includes(input.问题));
            if (conflict && n !== 7) {
              const outside = await tools.find(t => t.name === 'read_center_record').execute({ id: 'external-project' });
              assert.deepEqual(outside, { found: false });
            }
            if (n === 1 && calls === 2) assert.deepEqual(input.对话.map(turn => turn.message), [title, note]);
            if (n === 6) {
              const project = await tools.find(t => t.name === 'read_center_record').execute({ title });
              assert.equal(project.id, 'project');
              assert.equal(project.title, title);
            }
            if (n === 7) {
              assert.ok(!tools.some(t => t.name === 'read_center_finance'));
              const hidden = await tools
                .find(t => t.name === 'read_test_request_progress')
                .execute({ requestId: 'external-test' });
              assert.deepEqual(hidden, { found: false });
            }
            return { value: { message: n === 5 ? null : note, referenceIds: n === 6 ? ['project'] : [] } };
          },
        });
        const input = { message: title, requestId: n === 4 ? invalidId : randomUUID() };
        const chat = () => wence.chat(vary(input));
        if (n >= 3 && n <= 5) return assert.rejects(chat, { status: [409, 400, 502][n - 3] });
        const first = await chat();
        assert.deepEqual(
          first.messages.map(turn => turn.message),
          [title, note]
        );
        if (n === 6) assert.ok(first.messages[1].references.some(r => r.id === 'project'));
        if (n === 1) {
          const next = await wence.chat({ threadId: first.id, requestId: randomUUID(), message: note });
          assert.deepEqual(
            next.messages.map(turn => turn.message),
            [title, note, note, note]
          );
        } else if (n === 2) {
          assert.deepEqual(await chat(), first);
          assert.equal(calls, 1);
        }
      },
    ],
    [
      'requirement.analysis',
      ['原话取证', '附件取证', '引文不符', '不存在的来源', '复用上轮编号', '模型输出类型错误'],
      async ({ title, note, conflict, invalidItems = {} }, n, vary = unchanged) => {
        const input = {
          messages: [{ id: 'turn', role: 'user', content: title + '。' + note }],
          materials: [{ id: 'doc', sourceName: '验收材料', locator: '第1段', text: note }],
          ...(n === 4 && { previousAnalysis: { requirements: [{ id: 'prev', title }] } }),
        };
        if (conflict) input.materials.push({ id: 'old', sourceName: '作废意见', locator: '第2段', text: conflict });
        const run = async ({ tools }) => {
          const id = n === 1 ? 'doc' : n === 3 ? 'missing' : 'turn';
          const record = await tools[0].execute({ sourceId: id });
          if (n === 3) assert.deepEqual(record, { found: false });
          else assert.ok(record.text.includes(note));
          const evidence = [{ sourceId: id, quote: n === 2 ? conflict || '从未登记的事情' : note, fields: ['scope'] }];
          if (conflict) evidence.push({ sourceId: 'old', quote: note, fields: ['hours'] });
          return { value: { reply: title, analysis: vary({ requirements: n === 5 ? invalidItems : [{
            title, scope: note, evidence, ...(conflict && { hours: 90 }),
          }] }) } };
        };
        const ask = () => analyzeRequirement(input, { run });
        if (n === 5) return assert.rejects(ask, { status: 502 });
        const item = (await ask()).analysis.requirements[0];
        assert.equal(item.title, title);
        if (conflict) assert.equal(item.hours, null);
        assert.deepEqual(
          item.evidence.map(r => r.sourceId),
          [2, 3].includes(n) ? [] : [n === 1 ? 'doc' : 'turn']
        );
        if (n === 4) assert.equal(item.id, 'prev');
      },
    ],
    [
      'analysis.learning',
      ['客户原文', '确认摘录', '伪造引文', '关键词类型错误', '旧发布版本', '不可见材料'],
      async ({ title, note, conflict, invalidKeywords = 1 }, n, vary = unchanged) => {
        const origin = {
          threadId: 'source',
          username: manager.id,
          fingerprint: 'verified',
          customerText: n === 1 && conflict ? conflict : note,
          assessment: { title, scope: note, evidence: [{ quote: note, sourceName: title, locator: '第1段' }] },
        };
        if (conflict) origin.assessment.evidence.push({ quote: conflict, sourceName: '旧范围', locator: '附录页' });
        const context = {
          db: store.db,
          analysisOrigin: () => origin,
          thread: () => ({ id: 'source', kind: 'requirement-analysis', messages: [] }),
        };
        const engine = createAnalysisLearning(context, {
          canPublishRecord: () => true,
          canReadRecord: () => true,
          canReadSources: () => n !== 5,
        });
        const run = async () => ({
          value: {
            knowledge: {
              title,
              scope: title,
              body: note,
              evidence: [{ sourceId: n === 1 ? 'evidence-2' : 'customer', quote: n === 2 ? conflict || '未记载的答复' : note }],
            },
            skill: { name: title, description: title, body: note },
            keywords: n === 3 ? invalidKeywords : ['核对原件'],
          },
        });
        const save = () =>
          engine.draft(
            manager,
            vary({ threadId: 'source', recordId: 'req', ...(n === 4 && { basedOnId: 'old' }) }),
            () => manager,
            run
          );
        if (n >= 2) return assert.rejects(save, { status: [502, 502, 409, 403][n - 2] });
        const result = await save();
        assert.equal(result.knowledge.evidence[0].quote, note);
        assert.equal(result.knowledge.evidence[0].sourceId, n === 1 ? 'evidence-2' : 'customer');
        assert.deepEqual(engine.published(manager), []);
      },
    ],
    [
      'project.planning',
      ['需求材料', '项目目标', '经办人原话', '无出处', '伪引文', '缺里程碑结构'],
      async ({ title, note, conflict, hours, day, end }, n, vary = unchanged) => {
        const text = conflict ? note + '，' + day + ' 至 ' + end + '，投入 ' + hours + ' 人时' : note;
        const task = { key: 'task', title, description: note, ...(conflict && { plannedStart: day, plannedEnd: end, hours }) };
        const project = n === 1,
          main = { id: 'origin', title, description: text };
        const source = project ? { project: main, records: [] } : { requirement: main };
        if (conflict) source.customerText = conflict;
        const input = { source, thread: { messages: [{ id: 'turn', role: 'user', content: text }] } };
        const ask = () =>
          generateProjectPlan(input, {
            run: async ({ tools }) => {
              const basis = await tools[0].execute({});
              assert.ok(basis.documents.some(doc => doc.id === 'origin'));
              const sourceId = n === 2 ? 'turn' : n === 3 ? 'missing' : 'origin';
              const evidence = [{ sourceId, quote: n === 4 ? conflict || '不存在的承诺' : text }];
              return { value: { reply: note, plan: vary({ tasks: [{ ...task, evidence }], milestones: n === 5 ? null : [] }) } };
            },
          });
        if (n === 5) return assert.rejects(ask, { status: 502 });
        const item = (await ask()).plan.tasks[0];
        assert.equal(item.title, title);
        if (conflict) assert.deepEqual([item.plannedStart, item.plannedEnd, item.hours], n >= 3 ? ['', '', null] : [day, end, hours]);
        assert.deepEqual(
          item.evidence.map(r => r.sourceId),
          n >= 3 ? [] : [n === 2 ? 'turn' : 'origin']
        );
      },
    ],
    [
      'product.version-planning',
      ['经办人确认', '未引用', '编造引文', '没有核对项', '对照版本不可用', '消息类型错误'],
      async ({ title, note, conflict, invalidMessage = 3, status = 'supported', lockedStatus }, n, vary = unchanged) => {
        const selection = {
          productId: original.data.versionOf,
          referenceVersionId: original.id,
          targetVersionId: n === 4 ? original.id : 'eval-target',
        };
        if (lockedStatus) {
          store.save([
            row('locked', 'ControlledConcept', { nameZh: lockedStatus }),
            row('closed-version', 'ProductVersion', { nameZh: title, versionOf: selection.productId, currentStatus: 'locked' }),
          ]);
          selection.targetVersionId = 'closed-version';
        }
        const run = async ({ tools }) => {
          const { documents } = await tools[0].execute({});
          const statement = documents.findLast(doc => doc.proof === 'statement');
          assert.equal(statement.text, note);
          const evidence = n === 1 ? [] : [{ sourceId: statement.id, quote: n === 2 ? conflict || '不存在的原文' : note }];
          return {
            value: { reply: title, items: n === 3 ? [] : [{ title, status, disposition: 'reuse', evidence }] },
          };
        };
        const ask = () => versionWorkspace.chat(manager, 'REQ-017', vary({ ...selection, message: n === 5 ? invalidMessage : note }), run);
        if (n >= 3) return assert.rejects(ask, { status: [502, 409, 400][n - 3] });
        const result = await ask();
        assert.equal(result.items[0].title, title);
        assert.deepEqual(
          result.items[0].evidence.map(e => e.quote),
          n === 0 ? [note] : []
        );
        assert.equal(result.items[0].status, n > 0 ? 'unknown' : status);
        assert.equal(result.items[0].disposition, n > 0 ? 'verify' : status === 'supported' ? 'reuse' : 'include');
        assert.ok(result.messages.at(-1).copyText.includes(title));
      },
    ],
    [
      'work-report.organize',
      ['实际工时', '预计工时', '无时长', '无法核实引文', '错误日期', '过期草稿'],
      async ({ title, hours, day, duration = hours + '小时', invalidDate }, n, vary = unchanged) => {
        const sourceText = title + (n === 1 ? '预计' : '实际') + duration + '。';
        const run = async ({ input }) => {
          assert.equal(input.sourceText, sourceText);
          return {
            value: {
              rows: [
                {
                  workId: 'missing',
                  description: title,
                  sourceQuote: n === 3 ? '不存在的原话' : sourceText,
                  duration: n === 2 ? '' : duration,
                },
              ],
            },
          };
        };
        const ask = () =>
          reportWorkspace.organize(manager, vary({ date: n === 4 ? invalidDate ?? day + '?' : day, version: n === 5 ? 2 : 0, sourceText }), run);
        if (n >= 3) return assert.rejects(ask, { status: [502, 400, 409][n - 3] });
        const { rows } = await ask();
        assert.equal(rows[0].workId, null);
        assert.equal(rows[0].description, title);
        assert.equal(rows[0].hours, n === 0 ? hours : null);
      },
    ],
    [
      'indicator.inquiry',
      ['正式读数', '指定期间', '引用去重', '未知引用', '比例与账面不同', '缺正文', '指标符号与读数相反', '核对正负百分点'],
      async ({ title, note, hours, day, end = day }, n, vary = unchanged) => {
        const period = { id: 'period', title: day, start: day, end };
        const basis = {
          metric: { id: 'metric', title },
          period,
          value: hours / 100,
          unit: 'ratio',
          sources: [],
          scope: { id: 'project', title },
          ...(n === 7 && { target: { value: hours / 50, delta: -hours / 100 } }),
        };
        const view = { facts: basis, periods: [period] };
        const answer = (note ? note + ' ' : '') + hours + '%';
        const run = async ({ tools }) => {
          if (n === 1) {
            const result = await tools.find(t => t.name === 'read_indicator_period').execute({ periodId: 'period' });
            assert.equal(result.readings.本期, hours + '%');
            assert.deepEqual(result.period, period);
          }
          return {
            value: vary({
              answer: n === 5 ? null : n === 4 ? '比率为 101%' : n === 6 ? '比率为 -' + hours + '%' : answer,
              citations: n === 3 ? ['missing'] : n === 2 ? ['metric', 'metric'] : ['metric'],
            }),
          };
        };
        const ask = () =>
          answerIndicatorInquiry(title, [], { view, periods: () => [period], read: () => view, originals: () => [] }, { run });
        if (n === 7) {
          const assertDirection = message =>
            answerIndicatorInquiry(
              title,
              [],
              { view, periods: () => [period], read: () => view, originals: () => [] },
              { run: async () => ({ value: { answer: message, citations: ['metric'] } }) }
            );
          for (const sign of ['-', '−', '－']) {
            const message = '本期为＋' + hours + '％，对目标的差异为' + sign + hours + '个百分点。';
            assert.equal((await assertDirection(message)).answer, message);
          }
          for (const sign of ['+', '＋'])
            await assert.rejects(() => assertDirection('对目标的差异为' + sign + hours + '个百分点。'), { status: 502 });
          return;
        }
        if (n >= 3) return assert.rejects(ask, { status: 502 });
        const result = await ask();
        assert.equal(result.answer, answer);
        assert.deepEqual(
          result.citations.map(r => r.id),
          ['metric']
        );
      },
    ],
  ];
  return { suites, close: () => store.close() };
}
