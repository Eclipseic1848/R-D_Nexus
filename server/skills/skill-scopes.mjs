import { parseDocument } from 'yaml';
import { defaultSkillAssistant, skillAssistantOptions } from '../../shared/skills/skill-assistants.mjs';

export { skillAssistantOptions };

const field = 'rd-nexus-assistants';
const changesField = 'rd-nexus-capability-changes';
const legacy = { assistantScopes: [defaultSkillAssistant], assistantScenarios: {}, capabilityChanges: '' };
const known = new Set(skillAssistantOptions.map(item => item.id));
const header = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

export function skillSupportsAssistant(metadata, assistantKey = defaultSkillAssistant) {
  return (metadata.assistantScopes ?? legacy.assistantScopes).includes(assistantKey);
}

function document(markdown) {
  const match = header.exec(markdown);
  if (!match) invalid('请先填写 SKILL.md 的 YAML 头部');
  const doc = parseDocument(match[1]);
  if (doc.errors.length) invalid('SKILL.md 的 YAML 头部格式有误');
  return { doc, match };
}

function validated(scenarios, capabilityChanges) {
  if (!scenarios || typeof scenarios !== 'object' || Array.isArray(scenarios)) invalid('请为技能选择适用助手');
  const entries = Object.entries(scenarios);
  if (!entries.length || entries.some(([id]) => !known.has(id))) invalid('请选择研枢现有的适用助手');
  if (entries.some(([, value]) => typeof value !== 'string' || !value.trim() || value.trim().length > 300)) {
    invalid('请为每个适用助手填写业务场景和预期结果，最多 300 个字符');
  }
  if (typeof capabilityChanges !== 'string' || capabilityChanges.trim().length > 500) {
    invalid('资料和工具变更说明最多 500 个字符');
  }
  return { assistantScopes: skillAssistantOptions.filter(item => Object.hasOwn(scenarios, item.id)).map(item => item.id),
    assistantScenarios: Object.fromEntries(entries.map(([id, value]) => [id, value.trim()])),
    capabilityChanges: capabilityChanges.trim() };
}

export function readSkillScopes(markdown) {
  if (!header.test(markdown)) return null;
  const { doc } = document(markdown);
  const saved = doc.getIn(['metadata', field]);
  if (saved === undefined) return null;
  if (typeof saved !== 'string') invalid('技能的适用范围格式有误，请重新核对');
  let scenarios;
  try { scenarios = JSON.parse(saved); } catch { invalid('技能的适用范围格式有误，请重新核对'); }
  return validated(scenarios, doc.getIn(['metadata', changesField]) ?? '');
}

export function withSkillScopes(markdown, scenarios, capabilityChanges = '') {
  const scope = validated(scenarios, capabilityChanges);
  const { doc, match } = document(markdown);
  doc.setIn(['metadata', field], JSON.stringify(scope.assistantScenarios));
  doc.setIn(['metadata', changesField], scope.capabilityChanges);
  return '---\n' + doc.toString() + '---\n' + markdown.slice(match[0].length);
}

export function createSkillScopes(db, registry) {
  const get = db.prepare('SELECT scope FROM skill_version_scopes WHERE registry=? AND skillId=? AND versionId=?');
  const put = db.prepare('INSERT OR IGNORE INTO skill_version_scopes(registry,skillId,versionId,scope) VALUES (?,?,?,?)');
  return {
    get(skillId, versionId) {
      const row = get.get(registry, skillId, versionId);
      return row ? JSON.parse(row.scope) : legacy;
    },
    prepare(skillId, versionId, scope) {
      if (scope) put.run(registry, skillId, versionId, JSON.stringify(scope));
    },
  };
}
