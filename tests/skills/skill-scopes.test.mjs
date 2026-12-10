import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { createSkillScopes, readSkillScopes, skillSupportsAssistant, withSkillScopes } from '../../server/skills/skill-scopes.mjs';
import { prepareSkillHubPackage } from '../../server/skills/skillhub-import.ts';
import { openStore } from '../../server/storage/store.mjs';
import { visibleThread } from '../../server/assistants/assistant.mjs';
import { analysisSourceAccess } from '../../server/requirements/analysis-source-access.mjs';

test('同一技能只在发布的版本下提供审核过的助手范围', t => {
  const store = openStore(':memory:', undefined, randomBytes(18).toString('hex'), { username: 'scope.admin', name: '管理员' });
  t.after(() => store.close());
  const raw = '---\nname: acceptance-planning\ndescription: 核对验收依据\nversion: 1.1.0\nmetadata:\n  upstream: v2.3.0\n---\n按原始验收材料核对。\n';
  const scenarios = { analysis: '澄清关单验收条件和举证人。', 'project-planning': '按交期拆分任务与验收里程碑。' };
  const draft = withSkillScopes(raw, scenarios, '沿用各助手现有资料与业务工具');
  assert.match(draft, /upstream: v2\.3\.0/u);
  assert.ok(draft.endsWith('按原始验收材料核对。\n'));
  assert.equal(prepareSkillHubPackage(draft).version, '1.1.0');
  const scope = readSkillScopes(draft);
  assert.deepEqual(scope.assistantScenarios, scenarios);
  assert.throws(() => withSkillScopes(raw, { department: '不可用的助手' }), { status: 400 });
  assert.throws(() => withSkillScopes(raw, { analysis: ' ' }), { status: 400 });
  const data = createSkillScopes(store.db, 'http://example.test');
  data.prepare(12, 102, scope);
  assert.equal(skillSupportsAssistant(data.get(12, 101), 'project-planning'), false);
  assert.equal(skillSupportsAssistant(data.get(12, 102), 'project-planning'), true);
  assert.equal(skillSupportsAssistant(data.get(12, 102), 'test-design'), false);
  assert.equal(skillSupportsAssistant(createSkillScopes(store.db, 'http://other.test').get(12, 102), 'project-planning'), false);
});

test('跨助手的历史答复和技能版本随原始材料的访问权限回查', () => {
  const skillLoads = [{ id: 'skillhub-75-81', name: '条件核对', version: '1.0.0' }];
  const thread = { title: '知识综述', capabilityId: 'knowledge.search', messages: [
    { id: 'm1', role: 'assistant', content: '从受限原件整理的说明', skillLoads },
    { id: 'm2', role: 'assistant', content: '未使用任何方法的答复' },
  ] };
  let canReadSource = true;
  const access = analysisSourceAccess({ analysisOrigin: () => null }, (_user, id) => canReadSource && id === '来源需求',
    id => id === '75' ? '来源需求' : null);
  const user = { id: 'employee' };
  assert.deepEqual(visibleThread(thread, [], user, () => true, access.canRead).messages[0].skillLoads, skillLoads);
  canReadSource = false;
  const next = visibleThread(thread, [], user, () => true, access.canRead);
  assert.equal(next.messages[0].skillLoads, undefined);
  assert.doesNotMatch(next.messages[0].content, /受限原件/u);
  assert.equal(next.messages[1].content, '未使用任何方法的答复');
});
