// 切换模块时，从同一版本的详情还原跨模块引用，不能把详情字段留在摘要里。
export function recordReference(record, project = false) {
  const { id, type, data, archived, deleted, knowledgeBodyOmitted, knowledgeLibrary } = record;
  return { id, type, data: { nameZh: data.nameZh },
    ...(archived && { archived }), ...(deleted && { deleted }),
    ...(knowledgeBodyOmitted && { knowledgeBodyOmitted }),
    ...(knowledgeLibrary && { managedKnowledge: true }),
    ...(project && { canEdit: record.canEdit, frozen: record.frozen }) };
}
