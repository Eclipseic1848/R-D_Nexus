import { readKnowledgeLibrary, writeKnowledgeLibrary } from './knowledge-library.ts';
import { sendWorkspaceJson } from '../http/static-response.ts';

const indexed = item => item?.managed && !item.archive && item.status !== 'withdrawn';

export async function handleKnowledgeLibrary(
  { req, res, requestUrl, user, token, send, elapsed },
  { store, libraryContext, weknora, weknoraClient, filesForRecord, sharedMemory,
    syncKnowledgeFiles, retiredKnowledge, describeKnowledgeReview, knowledgeReview,
    reviewSubject, recordById, checkVersion, fail, bodyOf },
) {
  if (req.method === 'GET') {
    let records = store.records();
    let result = readKnowledgeLibrary(libraryContext(user), requestUrl.searchParams, records);
    if (weknora && indexed(result.item)) {
      const before = result.item;
      if (before.canEdit || before.canPublish || before.active) void syncKnowledgeFiles(before.id);
      const documents = await weknora.list(before.id);
      let comparisonText;
      if (weknoraClient.chunks && requestUrl.searchParams.get('compare') === '1') {
        const parts = await Promise.all(documents.filter(file => file.documentId && file.status === 'ready').map(async file => {
          const chunks = await weknoraClient.chunks(file.documentId).catch(() => []);
          return chunks.length ? [file.name, ...chunks.map(chunk => chunk.text)].join('\n') : '';
        }));
        comparisonText = [before.body, ...parts].filter(Boolean).join('\n\n');
      }
      const actor = store.session(token) || fail(401, '请重新登录');
      // 原件服务返回后重读权限和版本，复审信息与这次核对共用同一批业务记录。
      records = store.records();
      result = readKnowledgeLibrary(libraryContext(actor), requestUrl.searchParams, records);
      if (indexed(result.item)) {
        const attached = new Set(filesForRecord(result.item.id).map(file => file.id));
        result.item.documents = documents.filter(file => attached.has(file.fileId)).map(({ fileId, status, message }) => ({ fileId, status,
          ...(result.item.canEdit && { message }) }));
        if (comparisonText && result.item.version === before.version && documents.every(file => attached.has(file.fileId))) {
          result.item.comparisonText = comparisonText;
        }
      }
    }
    if (result.item?.managed) result.item.review = describeKnowledgeReview(store.session(token) || fail(401, '请重新登录'), result.item, records, true);
    const response = JSON.stringify(result);
    return await sendWorkspaceJson(req, res, response, elapsed);
  }
  const input = await bodyOf(req);
  let actor = store.session(token);
  if (!actor) fail(401, '请重新登录');
  if (['giveFeedback', 'setReviewDate', 'completeReview', 'transferReview'].includes(input?.action)) {
    if (typeof input.id !== 'string') fail(400, '请选择知识记录');
    const params = new URLSearchParams({ entry: input.id });
    const records = store.records();
    const { item } = readKnowledgeLibrary(libraryContext(actor), params, records);
    if (!item?.managed) fail(404, '知识记录不存在或无查看权限');
    const row = recordById(records, input.id), subject = reviewSubject(row);
    const rights = describeKnowledgeReview(actor, item, records, input.action === 'transferReview');
    if (input.action !== 'giveFeedback') checkVersion(row, input.version);
    const audit = subjectId => store.audit(actor.id, 'knowledge.review.' + input.action, item.id, '成功', subjectId);
    if (input.action === 'completeReview' && input.decision === 'revise') {
      if (!rights.canCompleteReview) fail(403, '请由知识负责人办理当前生效版本的复审');
      const result = writeKnowledgeLibrary({ ...libraryContext(actor), input: { ...input, action: 'revise' },
        reviewMaintainer: knowledgeReview.currentOwner(subject), onRevision: revisionId => {
          knowledgeReview.checkVersion(subject, input.reviewVersion);
          audit(knowledgeReview.complete(subject, actor.id, input.decision, input.reason, input.feedbackIds, undefined, revisionId).id);
        } });
      void syncKnowledgeFiles(result.item.id);
      return send(200, result);
    }
    store.transaction(() => {
      if (input.action === 'giveFeedback') {
        if (!rights.canGiveFeedback) fail(409, '请从当前生效的知识版本提交反馈');
        audit(knowledgeReview.feedback(subject, actor.id, input.content, input.location).id);
      } else if (input.action === 'setReviewDate') {
        if (!rights.canSetReview) fail(403, '请由知识负责人设置复审日期');
        knowledgeReview.checkVersion(subject, input.reviewVersion);
        knowledgeReview.setDate(subject, input.dueOn);
        audit('已更新复审日期');
      } else if (input.action === 'completeReview') {
        if (!rights.canCompleteReview) fail(403, '请由知识负责人办理当前生效版本的复审');
        knowledgeReview.checkVersion(subject, input.reviewVersion);
        audit(knowledgeReview.complete(subject, actor.id, input.decision, input.reason, input.feedbackIds, input.dueOn).id);
      } else {
        if (!rights.canTransfer) fail(403, '请由发布负责人办理交接');
        if (!rights.owners?.some(owner => owner.id === input.ownerId)) fail(409, '该人员当前无法接手复审，请重新选择有权查看资料的在岗人员');
        knowledgeReview.checkVersion(subject, input.reviewVersion);
        knowledgeReview.transfer(subject, actor.id, input.ownerId);
        audit(input.ownerId);
      }
    });
    // 本事务只写复审表和审计，重新读取复审结果时业务记录未改变。
    item.review = describeKnowledgeReview(actor, item, records, true);
    return send(200, { item });
  }
  let documentReady = false;
  if (weknora && typeof input?.id === 'string' && ['retryDocument', 'submit', 'publish'].includes(input.action)) {
    const { item } = readKnowledgeLibrary(libraryContext(actor), new URLSearchParams({ entry: input.id }));
    if (input.action === 'retryDocument') {
      if (!item?.canEdit) fail(403, '请由起草人重新处理原件');
      if (typeof input.fileId !== 'string' || !await weknora.retry(input.id, input.fileId)) fail(404, '知识原件不存在');
      const currentActor = store.session(token) || fail(401, '请重新登录');
      const current = readKnowledgeLibrary(libraryContext(currentActor), new URLSearchParams({ entry: input.id }));
      return send(200, current);
    }
    if (!item?.body && (input.action === 'submit' ? item?.canEdit : item?.canPublish)) {
      documentReady = (await weknora.list(input.id)).some(file => file.status === 'ready');
      actor = store.session(token) || fail(401, '请重新登录');
    }
  }
  const result = writeKnowledgeLibrary({ ...libraryContext(actor), input, documentReady });
  if (input.action === 'revise' || input.action === 'publish') void syncKnowledgeFiles(result.item.id);
  if (weknora && ['withdraw', 'archive'].includes(input.action)) void weknora.prune(retiredKnowledge).catch(() => {});
  if (weknora && input.action === 'removeAttachment') void weknora.prune().catch(() => {});
  if (sharedMemory && ['publish', 'withdraw'].includes(input.action)) {
    const { pending } = await sharedMemory.sync();
    if (pending) return send(200, { ...result, memorySyncPending: true });
  }
  return send(200, result);
}
