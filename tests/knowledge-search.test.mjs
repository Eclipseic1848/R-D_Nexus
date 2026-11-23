import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantReply } from '../server/assistant.mjs';

const user = { id: 'engineer', role: 'member', personId: 'PERSON-ENGINEER' };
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
const canRead = (actor, record) => record.id !== 'K-RESTRICTED';
const ask = message => assistantReply({ records, user, capabilityId: 'knowledge.search', message, canRead, canWrite: () => false });

test('知识检索引用真实条目并给出原文要点', () => {
  const reply = ask('Excel 导入失败，提示编码错误怎么处理');
  assert.match(reply.content, /UTF-8/u);
  assert.deepEqual(reply.references.map(item => item.id), ['K-EXCEL']);
  const router = ask('前端路由守卫怎么写');
  assert.deepEqual(router.references.map(item => item.id), ['K-ROUTER']);
});

test('无依据时明确回答无法回答，不编造引用', () => {
  const reply = ask('供应商结算税率如何确定');
  assert.match(reply.content, /无法回答/u);
  assert.deepEqual(reply.references, []);
});

test('无权限的知识条目不出现在结果和引用中', () => {
  const reply = ask('报价计税公式与折扣审批');
  assert.ok(!reply.references.some(item => item.id === 'K-RESTRICTED'));
  assert.doesNotMatch(reply.content, /计价公式/u);
});

test('同一问题重复检索结果稳定', () => {
  const first = ask('提测文档版本错配怎么避免');
  const second = ask('提测文档版本错配怎么避免');
  assert.deepEqual(first.references.map(item => item.id), second.references.map(item => item.id));
  assert.equal(first.content, second.content);
});
