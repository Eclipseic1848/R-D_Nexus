import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { currentAssistantStream, serveAssistantStream } from '../../server/assistants/assistant-stream.mjs';
import { createProductVersionPlanningWorkspace } from '../../server/products/product-version-planning.mjs';
import { createProjectPlanningWorkspace } from '../../server/projects/project-planning-workspace.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { openStore } from '../../server/storage/store.mjs';
import { createWorkReportWorkspace } from '../../server/work-reports/work-report.mjs';

test('计划与日报的正文可跨无关更新继续，依据更新后停止发送旧正文', async t => {
  for (const flow of ['项目计划', '产品版本计划', '工作填报']) {
    await t.test(flow, async () => {
      const store = openStore(':memory:', seedRecords);
      try {
        const user = { id: 'manager', role: 'manager', personId: 'PERSON-MANAGER' };
        const context = { store, canRead: () => true, canWrite: () => true,
          digest: value => createHash('sha256').update(JSON.stringify(value)).digest('hex') };
        const tasks = { id: 'REPORT-WORK', type: 'TrainingActivity', data: { nameZh: '整理测试记录', ownedBy: user.personId } };
        const other = { id: 'UNRELATED', type: 'Customer', data: { nameZh: '另一事项' } };
        store.save([tasks, other]);
        const writes = [];
        const response = Object.assign(new EventEmitter(), { writeHead() {}, write: chunk => writes.push(chunk) });
        function model(related) {
          const stream = currentAssistantStream();
          stream.delta('第一段');
          store.save([{ ...other, data: { nameZh: '另一事项已更新' } }]);
          stream.delta('无关更新后的正文');
          store.save([{ ...related, version: (related.version ?? 0) + 1, data: { ...related.data, nameZh: '业务依据已更新' } }]);
          stream.delta('更新前的旧正文');
        }
        const project = store.records().find(record => record.type === 'Project' && !record.frozen && !record.archived);
        const reference = store.records().find(record => record.id === 'VER-012');
        const projects = createProjectPlanningWorkspace({ ...context, generate: async () => {
          model(project);
          return { reply: '拟订结果', plan: { tasks: [], milestones: [] } };
        } });
        const versions = createProductVersionPlanningWorkspace({ ...context, requirementContext: projects.requirementContext, run: async () => {
          model(reference);
          return { value: { reply: '版本核对结果', items: [] } };
        } });
        const reports = createWorkReportWorkspace(context);
        let handle;
        if (flow === '项目计划') {
          handle = () => projects.chat(user, project.id, { message: '拟订项目计划' });
        } else if (flow === '产品版本计划') {
          handle = () => versions.chat(user, 'REQ-017', { message: '核对版本', productId: reference.data.versionOf,
            referenceVersionId: reference.id, targetVersionId: reference.id });
        } else {
          handle = () => reports.organize(user, { date: '2026-11-20', sourceText: '整理测试记录', version: 0 }, async () => {
            model(tasks);
            return { value: { rows: [{ workId: tasks.id, sourceQuote: '整理测试记录', description: '整理测试记录' }] } };
          });
        }
        const output = serveAssistantStream(response, '/preview-check', check => {
          assert.equal(typeof check, 'function');
          try { return check(); } catch { return false; }
        }, handle);
        if (flow === '工作填报') await output;
        else await assert.rejects(output, { status: 409 });
        const preview = writes.filter(chunk => !/^event: (status|step)\n/u.test(chunk));
        assert.deepEqual(preview.map(chunk => chunk.split('\n')[0]), ['event: delta', 'event: delta', 'event: reset']);
        assert.match(preview[1], /无关更新后的正文/u);
        assert.ok(writes.every(chunk => !chunk.includes('更新前的旧正文')));
      } finally { store.close(); }
    });
  }
});
