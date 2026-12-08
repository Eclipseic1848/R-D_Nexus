import { createHindsightMemory } from '../../server/memory/hindsight-memory.ts';

export function memoryTestBackend() {
  return createHindsightMemory() ?? inMemoryTestBackend();
}

export function inMemoryTestBackend() {
  const banks = new Map();
  return {
    bank: (kind, owner) => JSON.stringify([kind, owner]),
    async retain(bank, id, text, version) {
      if (!banks.has(bank)) banks.set(bank, new Map());
      banks.get(bank).set(id, { id, text, version });
    },
    async forget(bank, id) { banks.get(bank)?.delete(id); },
    async recall(bank, query, ids) {
      return [...(banks.get(bank)?.values() ?? [])].filter(hit => !ids || ids.includes(hit.id));
    },
  };
}

// 受控语义模型只用于检验业务处理。换种说法能否识别由真实模型泛化用例验证。
export async function memoryIntentFixture({ input }) {
  if (input.历史已选片段) return { value: { applicability: null, instruction: input.历史已选片段 } };
  if ('有待确认候选' in input) return { value: { scope: 'undecided', authorization: '' } };
  const message = input.当前发言;
  const result = (scope, details = {}) => ({ value: { scope, documentMode: 'business', needsBusinessReply: false, ...details } });
  const current = (scope, quote, extra) => result(scope, { origin: 'current', source: 'now', quote, authorization: message, ...extra });
  const prefer = new Map([
    ['这种按部门看成本的方式很合我的习惯', '按部门看成本'],
    ['我喜欢先看成本超预算的项目', '先看成本超预算的项目'],
  ]);
  if (prefer.has(message)) return current('preference', prefer.get(message));
  if (['不用了，这回这样就好', '不用记住'].includes(message)) return result('decline', { authorization: message });
  if (['就照你说的办，以后都用', '刚才那条记一下'].includes(message))
    return result('standing', { origin: input.待确认候选 ? 'offered' : input.刚保存且仍生效 ? 'saved' : 'unresolved', authorization: message });
  if (message === '将其变成我的记忆') {
    const quote = '有条目的有章节有段落的表达';
    const turn = input.本段对话.findLast(t => t.role === 'user' && t.text.includes(quote));
    return result('standing', { origin: 'priorUser', source: turn?.id, quote, authorization: message });
  }
  if (message === '把这条设为默认' || message === '把刚才的偏好记下') {
    const turn = input.本段对话.findLast(t => t.role === 'user');
    return result('standing', { origin: 'priorUser', source: turn?.id, quote: '项目负责人全名', authorization: message });
  }
  if (message === '以后用短句，同时给我项目摘要') return current('standing', '用短句', { needsBusinessReply: true });
  const saved = new Map([
    ['记住小王这个月薪酬是10000元', '小王这个月薪酬是10000元'],
    ['以后看项目时，先展示交付风险', '看项目时，先展示交付风险'],
    ['以后汇报预算先讲月度差额', '汇报预算先讲月度差额'],
    ['以后准备周会材料时，先列需要我拍板的事项。', '准备周会材料时，先列需要我拍板的事项'],
    ['以后汇报项目先讲风险。', '汇报项目先讲风险'],
    ['以后看项目时，先展示本月里程碑', '看项目时，先展示本月里程碑'],
  ]);
  return saved.has(message) ? current('standing', saved.get(message)) : result('ordinary', { needsBusinessReply: true });
}
