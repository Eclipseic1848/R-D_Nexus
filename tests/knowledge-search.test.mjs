import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseAnalysisMaterial } from '../server/analysis-materials.mjs';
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

test('没有命中时提示可尝试的关键词，引用为空', () => {
  const reply = ask('供应商结算税率如何确定');
  assert.match(reply.content, /没有找到.*关键词/u);
  assert.doesNotMatch(reply.content, /上传/u);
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

test('从运维手册查上线前备份位置，引用相邻说明和原始路径，只返回有权限的原件', async () => {
  const name = '研枢服务器部署与协同开发简明手册.docx';
  const content = await readFile(new URL('../docs/' + name, import.meta.url));
  const parsed = await parseAnalysisMaterial({ name, content });
  const search = message => assistantReply({
    records, user, capabilityId: 'knowledge.search', message, canRead, canWrite: () => false,
    knowledgeAttachments: [
      { ...parsed, recordId: 'K-EXCEL', id: 'file-manual' },
      { ...parsed, name: '受限手册.docx', recordId: 'K-RESTRICTED', id: 'file-private' },
    ],
  });
  for (const message of ['上线前备份在哪里', '正式站上线前的备份文件在哪里？', '上线前备份文件的存放路径是什么']) {
    const result = search(message);
    assert.match(result.content, /第 21 段[\s\S]*第 22 段[\s\S]*在原发布目录备份/u, message);
    assert.ok(result.content.includes(String.raw`D:\rd-nexus\backups\server-cutover`));
    assert.doesNotMatch(result.content, /受限手册/u);
    assert.deepEqual(result.references.map(item => item.id), ['K-EXCEL']);
    assert.deepEqual(result.knowledgeSources, [{ recordId: 'K-EXCEL', fileId: 'file-manual', fileName: name }]);
  }
  assert.ok(search('正式站的配置目录在哪里').content.includes(String.raw`D:\rd-nexus\config`));
  assert.ok(search('配置文件 work.env 在哪里').content.includes(String.raw`D:\rd-nexus\config\work.env`));
});

test('只在可见附件未能完整读取且未命中时提示检索范围', () => {
  const query = knowledgeAttachments => assistantReply({
    records, user, capabilityId: 'knowledge.search', message: '追踪星云磁轨', canRead, canWrite: () => false, knowledgeAttachments,
  });
  const file = { recordId: 'K-EXCEL', id: 'scan', name: '扫描件.pdf', unreadable: true };
  assert.match(query([file]).content, /部分附件未能完整读取/u);
  assert.doesNotMatch(query([{ ...file, recordId: 'K-RESTRICTED' }]).content, /部分附件|扫描件/u);
  const partial = { ...file, unreadable: false, truncated: true, excerpts: [{ location: '第 1 页', text: '追踪星云磁轨的观测登记方法。' }] };
  const hit = query([partial]);
  assert.match(hit.content, /第 1 页[\s\S]*观测登记方法/u);
  assert.deepEqual(hit.references.map(record => record.id), ['K-EXCEL']);
});
