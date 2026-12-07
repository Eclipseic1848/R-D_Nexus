import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseAnalysisMaterial } from '../../server/requirements/analysis-materials.mjs';
import { searchKnowledgePassages } from '../../server/knowledge/knowledge-search.mjs';

const knowledge = (id, questionText, answerText, extra = {}) => ({
  id, type: 'KnowledgeItem', version: 1, frozen: true,
  data: { entityId: id, nameZh: questionText, questionText, answerText, fileLocation: `D:/knowledge/${id}.pdf`, ...extra },
});
const records = [
  knowledge('K-EXCEL', 'Excel 导入提示编码错误', '导出为 UTF-8 编码的 CSV 后重新导入；GB18030 文件需要先转码。'),
  knowledge('K-ROUTER', '前端路由守卫怎么写', '在进入路由前检查登录状态，登录失效时跳回登录页并保留来源地址。'),
  knowledge('K-RESTRICTED', '报价计税公式与折扣审批', '内部计价公式和折扣审批口径，仅商务负责人可见。'),
  { id: 'LESSON-1', type: 'LessonLearned', version: 1, frozen: true,
    data: { entityId: 'LESSON-1', nameZh: '提测文档版本错配', description: '提测前核对需求修订与用例版本，避免按旧修订执行。' } },
];
const visible = records.filter(record => record.id !== 'K-RESTRICTED');
const ask = (question, attachments = []) => searchKnowledgePassages(question, visible, attachments);

test('检索返回稳定的真实段落，未命中与不可读的知识不列为来源', () => {
  const excel = ask('Excel 导入失败，提示编码错误怎么处理');
  assert.deepEqual(excel.top.map(hit => hit.item.id), ['K-EXCEL']);
  assert.match(excel.top[0].snippet, /UTF-8/u);
  assert.equal(excel.top[0].location, '知识答案');
  assert.deepEqual(ask('前端路由守卫怎么写').top.map(hit => hit.item.id), ['K-ROUTER']);
  assert.deepEqual(ask('供应商结算税率如何确定').top, []);
  assert.doesNotMatch(JSON.stringify(ask('报价计税公式与折扣审批')), /K-RESTRICTED|内部计价公式/u);
  assert.deepEqual(ask('提测文档版本错配怎么避免'), ask('提测文档版本错配怎么避免'));
});

test('从运维手册查上线前备份位置，可定位相邻说明与实际路径', async () => {
  const name = '研枢服务器部署与协同开发简明手册.docx';
  const content = await readFile(new URL('../../docs/deployment/' + name, import.meta.url));
  const parsed = await parseAnalysisMaterial({ name, content });
  const files = [
    { ...parsed, name, recordId: 'K-EXCEL', id: 'file-manual' },
    { ...parsed, name: '受限手册.docx', recordId: 'K-RESTRICTED', id: 'file-private' },
  ];
  for (const question of ['上线前备份在哪里', '正式站上线前的备份文件在哪里？', '上线前备份文件的存放路径是什么']) {
    const { top } = ask(question, files);
    const hit = top.find(item => item.file);
    assert.ok(hit, question);
    assert.match(hit.location, /第 21 段.*第 22 段/u);
    assert.match(hit.snippet, /在原发布目录备份/u);
    assert.ok(hit.snippet.includes('D:\\rd-nexus\\backups\\server-cutover'));
    assert.equal(hit.file.id, 'file-manual');
    assert.ok(top.every(item => item.item.id !== 'K-RESTRICTED'));
  }
  assert.ok(ask('正式站的配置目录在哪里', files).top.some(hit => hit.snippet.includes('D:\\rd-nexus\\config')));
  assert.ok(ask('配置文件 work.env 在哪里', files).top.some(hit => hit.snippet.includes('D:\\rd-nexus\\config\\work.env')));
});

test('区分未命中和可见附件读取不全，部分命中保留实际页码', () => {
  const file = { recordId: 'K-EXCEL', id: 'scan', name: '扫描件.pdf', unreadable: true };
  assert.deepEqual(ask('追踪星云磁轨', [file]), { top: [], incomplete: true });
  assert.deepEqual(ask('追踪星云磁轨', [{ ...file, recordId: 'K-RESTRICTED' }]), { top: [], incomplete: false });
  const partial = { ...file, unreadable: false, truncated: true, excerpts: [{ location: '第 1 页', text: '追踪星云磁轨的观测登记方法。' }] };
  const hit = ask('追踪星云磁轨', [partial]).top[0];
  assert.equal(hit.location, '第 1 页');
  assert.match(hit.snippet, /观测登记方法/u);
});
