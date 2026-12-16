import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';

const forms = new Map([
  ['procurement.prepare', 'eval-material'],
  ['value.measure', 'eval-value'],
]);
const edit = (title, note) => ({ current: title + '。其余照旧。', instruction: '将第一处标题改为' + note });
const editable = new Map([
  ['quote.prepare', 'description'],
  ['governance.review', 'note'],
]);

// 隔离库办理真实业务流程，模型返回可控结果，外部记忆和索引服务不参与。
export async function specializedHttp() {
  const password = randomBytes(18).toString('base64url');
  let respond;
  const options = {
    run: async request => {
      assert.ok(respond, '业务入口意外调用模型');
      return { value: await respond(request) };
    },
  };
  const row = (id, type, data) => ({ id, type, version: 1, data: { entityId: id, nameZh: id, ...data } });
  const seed = () => [
    ...seedRecords(),
    row('eval-opportunity', 'Opportunity', { ownedBy: 'PERSON-ADMIN', hasCustomer: ['eval-customer'] }),
    row('eval-customer', 'Customer', {}),
    row('eval-material', 'MaterialSpec', { modelText: '验收规格' }),
    row('eval-value', 'ValueCalculation', { calculationFor: 'PRJ-A' }),
  ];
  const app = createApp({
    filename: ':memory:',
    memoryBackend: null,
    weknoraClient: null,
    seed,
    initialPassword: password,
    businessDiscussionRuntimeOptions: options,
    quotePreparationRuntimeOptions: options,
    weeklyReportRuntimeOptions: options,
    governanceReviewRuntimeOptions: options,
  });
  try {
    await new Promise((resolve, reject) => app.server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + app.server.address().port + '/api';
    async function login(username) {
      const response = await fetch(origin + '/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(response.status, 200);
      return response.headers.get('set-cookie').split(';')[0];
    }
    const admin = await login('admin'),
      manager = await login('manager');
    async function call(path, input, status = 200, cookie = admin) {
      const response = await fetch(origin + path, {
        method: input ? 'POST' : 'GET',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: input && JSON.stringify(input),
      });
      const body = await response.json();
      assert.equal(response.status, status, JSON.stringify(body).slice(0, 240));
      return body;
    }
    const suites = new Map();
    function supplyBasis(id, title, description) {
      const record = app.store.records().find(entry => entry.id === id);
      app.store.save([{ ...record, version: record.version + 1, data: { ...record.data, nameZh: title, description } }]);
    }
    for (const [taskType, contextId] of forms) {
      suites.set(taskType, [
        ['从表单询问依据', '纠正未登记出处'],
        async ({ title, note, conflict }, second) => {
          let calls = 0;
          if (conflict) supplyBasis(contextId, title, conflict);
          respond = async ({ input }) => {
            const basis = input.本次办理依据 || input.已查办理依据[0];
            assert.ok(basis.references.some(r => r.id === contextId));
            if (conflict) {
              assert.equal(input.当前问题, title);
              const source = basis.evidence.item || basis.evidence.record;
              assert.equal(source.title, title);
              assert.equal(source.description, conflict);
            }
            return { answer: note, sourceIds: ++calls === 1 && second ? ['unknown'] : [contextId] };
          };
          const result = await call('/assistant/chat', { capabilityId: taskType, contextId, discuss: true, message: title });
          assert.equal(calls, second ? 2 : 1);
          const reply = result.thread.messages.at(-1);
          assert.equal(reply.content, note);
          assert.deepEqual(
            reply.references.map(r => r.id),
            [contextId]
          );
        },
      ]);
    }
    for (const [taskType, field] of editable) {
      suites.set(taskType, [
        ['拟订草稿正文', '按原文修改草稿'],
        async ({ title, note, type = 'Project', conflict }, second) => {
          const quote = taskType === 'quote.prepare';
          const base = quote ? '/quote-preparation' : '/governance-review';
          if (quote && conflict) supplyBasis('eval-opportunity', title, conflict);
          const scope = quote ? '?opportunityId=eval-opportunity' : '?catalogKind=classes&catalogId=' + type;
          const view = await call(base + scope);
          const request = quote
            ? { opportunityId: 'eval-opportunity', basisToken: view.basisToken }
            : { catalogKind: 'classes', catalogId: type, reviewToken: view.reviewToken, modification: title };
          if (second) request.revision = edit(title, note);
          respond = async ({ input }) => {
            if (quote && conflict) {
              assert.equal(input.商机.title, title);
              assert.equal(input.商机.description, conflict);
            }
            if (!quote) {
              assert.equal(input.对象, view.catalogSelection.title);
              assert.equal(input.拟修改内容, title);
            }
            if (second) assert.equal(input.原文, request.revision.current);
            return second ? { replacements: [{ original: title, replacement: note }] } : { [field]: note };
          };
          const result = await call(base + '/suggest', request);
          assert.equal(result[field], second ? note + '。其余照旧。' : note);
        },
      ]);
    }
    suites.set('project.weekly-report', [
      ['根据事实生成周报', '调整已选周报段落'],
      async ({ title, note, day }, second) => {
        // 一条本周验收记录足以核对初稿、来源序号和指定段落的改写。
        const marker = 'eval-weekly-' + day,
          state = app.store.records().find(r => r.type === 'ControlledConcept' && r.data.nameZh === '已完成');
        app.store.save([
          {
            ...row(marker, 'Task', { nameZh: title, taskInProject: 'PRJ-A', actualEnd: day, currentStatus: state.id }),
            updatedAt: day + 'T00:00:00.000Z',
          },
        ]);
        const base = '/weekly-review/project/PRJ-A';
        const view = await call(base + '?date=' + day, undefined, 200, manager);
        const body = { date: day, basisToken: view.basisToken };
        respond = async ({ input }) => {
          if (second) {
            assert.equal(input.selection, title);
            return { answer: note, changes: [{ original: title, replacement: note }] };
          }
          const fact = input.facts.find(f => f.text.includes(title));
          assert.ok(fact, '当前周报事实缺少本次验收记录');
          return { rows: [{ index: fact.index, text: note }] };
        };
        if (second) Object.assign(body, { question: '修改第一句', description: title + '。其余照旧。', selection: title });
        const result = await call(base + (second ? '/revise' : '/organize'), body, 200, manager);
        if (second) assert.equal(result.description, note + '。其余照旧。');
        else assert.ok(result.description.includes(note));
      },
    ]);
    return {
      suites,
      close: () => {
        app.server.closeAllConnections();
        return app.close();
      },
    };
  } catch (error) {
    app.server.closeAllConnections();
    await app.close();
    throw error;
  }
}
