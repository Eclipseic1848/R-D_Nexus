export const assistantDraftForms = {
  'requirement.draft': {
    type: 'Requirement',
    restore: (proposal, [data], prior) => ({
      contextId: proposal.contextId || '',
      message: data.description || prior,
      fields: { nameZh: data.nameZh || '', acceptanceCriteria: data.acceptanceCriteria || '' },
    }),
  },
  'project.tasks': {
    type: 'Task',
    messageField: 'taskTitles',
    restore: (proposal, data) => ({
      contextId: proposal.contextId || data[0].taskInProject || '',
      message: '',
      fields: { taskTitles: data.map(item => item.nameZh).join('\n') },
    }),
  },
  'daily.compose': {
    type: 'WorkLog',
    restore: (proposal, [data], prior) => ({
      contextId: proposal.contextId || data.workFor || '',
      message: proposal.original?.progress ?? (data.description || prior),
      fields: { effortValue: data.effortValue ?? '', reportedDate: data.reportedDate || '',
        ...(proposal.original?.blockers && { blockers: proposal.original.blockers }) },
    }),
  },
};

export function restoreAssistantDraft(proposal, priorMessage = '', forms = assistantDraftForms) {
  const operations = proposal.operations || [];
  if (!operations.length) return null;
  const match = Object.entries(forms).find(([, form]) => operations.every(item => item.type === form.type));
  if (!match) return null;
  const [capabilityId, form] = match;
  return { capabilityId, ...form.restore(proposal, operations.map(item => item.data || {}), priorMessage) };
}
