const editableFields = [
  'title', 'description', 'scope', 'acceptanceCriteria', 'capability', 'feasibility',
  'people', 'hours', 'cost', 'missingInformation', 'estimateBasis',
];
const labels = {
  title: '需求名称', description: '需求描述', scope: '本次范围', acceptanceCriteria: '验收条件',
  capability: '已有能力', feasibility: '能否承接', people: '人员投入', hours: '预计工时',
  cost: '预计成本', missingInformation: '待确认事项', estimateBasis: '计算依据',
};
const estimateFields = ['people', 'hours', 'cost'];

function fail(status, message, details) {
  throw Object.assign(new Error(message), { status, details });
}

function textOf(value, field) {
  if (value == null) return '';
  if (typeof value !== 'string') fail(400, `请填写${labels[field]}的文字内容`);
  const text = value.trim();
  const limit = field === 'title' ? 160 : 4_000;
  if (text.length > limit) fail(400, `${labels[field]}最多可填写 ${limit} 字`);
  return text;
}

export function prepareAnalysisConfirmation(thread, input, username) {
  if (thread?.kind !== 'requirement-analysis' || thread.id !== input.threadId) {
    fail(404, '找不到这次需求分析，请重新选择会话');
  }
  if (input.updatedAt !== thread.updatedAt && (!thread.assessmentAt || input.updatedAt !== thread.assessmentAt)) fail(409, '对话有新的分析结果，请重新核对后保存', { conflict: 'analysis' });
  const current = thread.analysis?.requirements.find(item => item.id === input.itemId);
  if (!current) fail(404, '找不到这项待确认需求，请重新选择');
  if (!input.fields || typeof input.fields !== 'object' || Array.isArray(input.fields)) fail(400, '请核对需求内容后保存');

  const assessment = Object.fromEntries(editableFields.map(field => {
    const value = Object.hasOwn(input.fields, field) ? input.fields[field] : current[field];
    return [field, textOf(value, field)];
  }));
  if (!assessment.title) fail(400, '请填写需求名称');
  const editedFields = editableFields.filter(field => assessment[field] !== (current[field] ?? '').trim());
  if (estimateFields.some(field => editedFields.includes(field) && assessment[field]) && !assessment.estimateBasis) {
    fail(400, '请填写调整人员、工时或成本所用的计算依据');
  }
  assessment.id = current.id;
  // 原文继续保留可核对的字段，人工改过的结论由确认人填写依据。
  assessment.evidence = (current.evidence || []).flatMap(reference => {
    const linkedFields = reference.fields || [];
    const fields = linkedFields.filter(field => !editedFields.includes(field));
    if (!fields.length && linkedFields.length) return [];
    return [{ ...reference, fields }];
  });
  assessment.editedFields = [...new Set([...(current.editedFields || []), ...editedFields])];

  const description = [assessment.description];
  if (assessment.scope && assessment.scope !== assessment.description) description.push(`本次范围\n${assessment.scope}`);
  const feedbackSources = thread.messages.filter(message => thread.feedbackIds?.includes(message.feedbackId))
    .map(message => ({ id: message.feedbackId, text: message.content }));
  return {
    recordInput: {
      type: 'Requirement',
      data: {
        nameZh: assessment.title,
        description: description.filter(Boolean).join('\n\n'),
        acceptanceCriteria: assessment.acceptanceCriteria,
      },
    },
    snapshot: {
      threadId: thread.id,
      itemId: current.id,
      username,
      ...(thread.feedbackIds?.length && { feedbackIds: [...thread.feedbackIds] }),
      ...(feedbackSources.length && { feedbackSources }),
      customerText: thread.feedbackIds?.length ? thread.messages.filter(message => message.feedbackId).map(message => message.content).join('\n\n') : thread.messages.find(message => message.role === 'user' && message.content)?.content || '',
      assessment,
      ...(thread.knowledgeDependencies?.length && { knowledgeDependencies: thread.knowledgeDependencies }),
      materials: thread.materials.map(material => ({
        id: material.id,
        name: material.name,
        ...(material.feedbackId && { feedbackId: material.feedbackId }),
        truncated: material.truncated,
        excerpts: material.excerpts.map(({ id, location, text }) => ({ id, location, text })),
      })),
    },
  };
}
