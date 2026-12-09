import { createSkillHubClient, SkillHubError } from './skillhub.ts';
import { createSkillHubAuthoring } from './skillhub-authoring.ts';
import { createSkillHubImporter, prepareSkillHubPackage } from './skillhub-import.ts';
import { createSkillHubReview } from './skillhub-review.ts';
import { createSkillHubSession } from './skillhub-session.ts';
import { createSkillFavorites } from './skill-favorites.ts';
import { createSkillHubSources } from './skillhub-sources.ts';
import { createSkillUseLifecycle } from './skill-use-lifecycle.ts';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function selection(value) {
  const parts = typeof value === 'string' && /^(\d{1,16})\/([a-z0-9-]{1,64})\/([a-z0-9-]{1,64})$/u.exec(value);
  if (!parts || !Number(parts[1]) || !Number.isSafeInteger(Number(parts[1]))) fail(400, '请选择一个办理方法');
  return { id: Number(parts[1]), namespace: parts[2], slug: parts[3] };
}

function skillBody(markdown) {
  return markdown.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/u, '').trim();
}

function missingSkillResources(markdown) {
  const paths = skillBody(markdown).matchAll(/(?:\]\(\s*<?|`)((?:\.\/)?(?:references|assets|scripts)\/[^>\r\n)`#]+)[>)`#]/gu);
  return [...new Set(Array.from(paths, match => match[1].trim().replace(/\s+["'].*$/u, '')))];
}

export function createSkillCenter(store, { url, namespace, readToken, tokenKey, sourceNamespace, sourceToken, serviceAccounts },
  { canReadSource, canManageSource = canReadSource, canClaim, canImport, canReview, sourceSkillName, maintainerName }, sources = createSkillHubSources(store)) {
  const hub = createSkillHubClient(url);
  const registry = new URL(url).href.replace(/\/$/u, '');
  if (!readToken?.trim() || typeof namespace !== 'string' || !/^[a-z0-9-]{1,64}$/u.test(namespace)) fail(500, '请配置办理方法目录及只读令牌');
  if ((sourceNamespace || sourceToken) && (!sourceNamespace || sourceNamespace === namespace
    || !/^[a-z0-9-]{1,64}$/u.test(sourceNamespace) || !sourceToken?.trim())) fail(500, '请设置来源办理方法的目录和只读令牌');
  const session = createSkillHubSession(url, serviceAccounts);
  const importer = createSkillHubImporter(session);
  const authoring = createSkillHubAuthoring(session);
  const review = createSkillHubReview(session, [namespace, sourceNamespace].filter(Boolean));
  const lifecycle = createSkillUseLifecycle(store);
  const reviewSource = store.db.prepare('SELECT recordId,draftId,skillId,version,revision,submitter FROM skill_review_sources WHERE registry=? AND namespace=? AND slug=?');
  const knownDraft = store.db.prepare('SELECT slug FROM skill_review_sources WHERE registry=? AND namespace=? AND draftId=?');
  const saveReviewSource = store.db.prepare('INSERT OR IGNORE INTO skill_review_sources(registry,namespace,slug,draftId,recordId) VALUES (?,?,?,?,?)');
  const updateReviewSource = store.db.prepare('UPDATE skill_review_sources SET skillId=?,version=?,revision=?,submitter=? WHERE registry=? AND namespace=? AND slug=?');
  const submitting = new Set();
  const favorites = createSkillFavorites(store, { registry, namespace, tokenKey, hub });

  function scopedSource(user, target) {
    const source = sources.bySkillHubId(String(target.id));
    if (target.namespace === namespace) return source ? null : undefined;
    if (!source || !sourceNamespace || target.namespace !== sourceNamespace || !sourceToken
      || source.registry !== registry || source.namespace !== target.namespace || source.slug !== target.slug
      || !canReadSource(user, source.recordId)) return null;
    return source;
  }

  function visible(user, skill, includePaused = false) {
    if (!skill || scopedSource(user, skill) === null) return null;
    const source = sources.bySkillHubId(String(skill.id));
    if (source && skill.visibility !== 'NAMESPACE_ONLY') return null;
    const use = lifecycle.get(registry, skill.id);
    if (use && !includePaused) return null;
    const displayName = source && (!skill.displayName || skill.displayName === skill.slug)
      ? sourceSkillName?.(user, source.recordId) || skill.displayName || skill.slug : skill.displayName || skill.slug;
    return { ...skill, displayName, ownerDisplayName: maintainerName || '系统管理员',
      ...(source && { sourceRecordId: source.recordId }), ...(use && { lifecycle: use }) };
  }

  async function lookup(user, query, token, size = 20) {
    const released = hub.search(query, token, namespace, size);
    const linked = sourceNamespace && sources.list(registry, sourceNamespace).some(source => canReadSource(user, source.recordId))
      ? hub.search(query, sourceToken, sourceNamespace, size) : [];
    return (await Promise.all([released, linked])).flat();
  }

  async function relatedForTurn(user, query, token) {
    const terms = Array.from(new Intl.Segmenter('zh', { granularity: 'word' }).segment(query.slice(0, 1000)))
      .filter(term => term.isWordLike && term.segment.length >= 2).map(term => term.segment);
    const found = await lookup(user, [...new Set(terms)].slice(-6).join(' '), token);
    const score = skill => new Set(terms.filter(term => (skill.displayName + ' ' + skill.summary).includes(term))).size;
    return (found.length ? found : await lookup(user, '', token, 60))
      .filter(skill => visible(user, skill)).map(skill => ({ skill, score: score(skill) }))
      .sort((a, b) => b.score - a.score).slice(0, 3).map(row => row.skill);
  }

  async function targetOf(user, target, token, includePaused = false) {
    const source = scopedSource(user, target);
    if (source === null) return null;
    const reader = source ? sourceToken : token;
    const skill = visible(user, await hub.get(target.namespace, target.slug, reader, target.id), includePaused);
    return skill && { skill, reader, source };
  }

  function catalogRows(user, skills, includePaused, includeArchived) {
    return skills.map(skill => visible(user, skill, includePaused))
      .filter(skill => skill && (includeArchived || skill.lifecycle?.status !== 'archived'))
      .map(skill => ({ ...skill, starred: favorites.favorite(user, skill.id) }));
  }

  async function favoritesOf(user, query) {
    await favorites.importLegacy(user);
    const saved = favorites.ids(user);
    if (!saved.size) return [];
    const scoped = sources.list(registry, sourceNamespace || '');
    const native = [];
    for (let page = 0; ; page += 1) {
      const { skills, more } = await hub.searchPage(query, readToken, namespace, 60, page);
      native.push(...skills.filter(skill => saved.has(String(skill.id))));
      if (!more) break;
    }
    const linked = await Promise.all(scoped.filter(source => saved.has(source.skillHubId) && canReadSource(user, source.recordId))
      .map(source => targetOf(user, { id: Number(source.skillHubId), namespace: source.namespace, slug: source.slug }, readToken, true)));
    return [...native, ...linked.flatMap(item => item?.skill && (item.skill.displayName + ' ' + item.skill.summary + ' ' + item.skill.slug)
      .toLowerCase().includes(query.toLowerCase()) ? [item.skill] : [])];
  }

  async function fromHub(operation) {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof SkillHubError)) throw error;
      if (error.status === 404) fail(404, '找不到该办理方法或审核记录');
      if (error.status === 409) fail(409, '办理状态已变化，请刷新后重试');
      if (error.status === 429) fail(429, '办理请求较多，请稍后重试');
      fail(502, '办理方法服务暂时不可用，请稍后重试');
    }
  }

  function draftScope(user, recordId) {
    if (!canImport(user)) fail(403, '请由办理方法维护人导入和送审');
    if (!recordId) return namespace;
    if (!sourceNamespace) fail(409, '来源办理方法的维护空间尚未开通');
    if (!canManageSource(user, recordId)) fail(403, '当前账号无权维护此需求的办理方法');
    return sourceNamespace;
  }

  function sourceScope(user, recordId) {
    if (typeof recordId !== 'string' || !recordId) fail(400, '请选择来源需求');
    draftScope(user, recordId);
    sources.requirePublished(recordId, (id, entry) => canClaim(user, id, entry));
  }

  function sourceCandidate(target, recordId) {
    if (target.namespace !== sourceNamespace) return false;
    const skillId = String(target.id);
    const bound = sources.bySkillHubId(skillId);
    const existing = sources.byRecordId(recordId);
    const binding = reviewSource.get(registry, target.namespace, target.slug);
    return (!bound || (bound.recordId === recordId && (!bound.registry
      || (bound.registry === registry && bound.namespace === target.namespace && bound.slug === target.slug))))
      && (!existing || existing.skillHubId === skillId)
      && (!binding || binding.recordId === recordId);
  }

  function reviewRecord(task) {
    const binding = reviewSource.get(registry, task.namespace, task.slug);
    if (binding) return binding.recordId;
    const source = sources.bySkillHubId(String(task.skillId));
    return source?.registry === registry && source.namespace === task.namespace && source.slug === task.slug
      ? source.recordId : null;
  }

  function canSeeReview(user, task) {
    if (!canReview(user)) return false;
    const recordId = reviewRecord(task);
    return task.namespace === namespace ? !recordId
      : task.namespace === sourceNamespace && !!recordId && canReadSource(user, recordId);
  }

  function reviewView(task) {
    const phase = task.status === 'PENDING' && ['SCANNING', 'SCAN_FAILED'].includes(task.versionStatus) ? task.versionStatus : task.status;
    const status = { APPROVED: 'PUBLISHED', PENDING_REVIEW: 'PENDING' }[phase] || phase;
    const binding = task.namespace && task.slug && reviewSource.get(registry, task.namespace, task.slug);
    return { id: task.id, skillName: task.slug, displayName: task.displayName, version: task.version,
      status, submittedAt: task.submittedAt, reason: task.reason,
      ...(task.status === 'APPROVED' && binding?.recordId && !sources.byRecordId(binding.recordId) && { needsSourceLink: true }),
      ...(binding && binding.version === task.version && { submitter: binding.submitter }) };
  }

  return {
    async visibleRecent(user, ids) {
      if (!ids.size) return new Set();
      try {
        const visibleIds = new Set();
        for (let page = 0; ; page += 1) {
          const { skills, more } = await hub.searchPage('', readToken, namespace, 60, page);
          for (const skill of skills) {
            const id = String(skill.id);
            if (ids.has(id) && visible(user, skill, true)) visibleIds.add(id);
          }
          if (!more || visibleIds.size === ids.size) break;
        }
        const linked = await Promise.all(sources.list(registry, sourceNamespace || '')
          .filter(source => ids.has(source.skillHubId) && canReadSource(user, source.recordId))
          .map(source => targetOf(user, { id: Number(source.skillHubId), namespace: source.namespace, slug: source.slug }, readToken, true)
            .catch(error => {
              if (error instanceof SkillHubError && [401, 403].includes(error.status)) return null;
              throw error;
            })));
        for (const item of linked) if (item) visibleIds.add(String(item.skill.id));
        return visibleIds;
      } catch (error) {
        if (error instanceof SkillHubError) fail(502, '暂时无法读取近期使用');
        throw error;
      }
    },
    async list(user, query, recordId, onlyFavorites, page = 0, manage = false) {
      const permissions = { canImport: canImport(user), canMaintain: canReview(user) };
      let sourceTitle;
      try {
        if (recordId) {
          sourceScope(user, recordId);
          sourceTitle = store.records().find(record => record.id === recordId)?.data.nameZh || recordId;
          const { skills: owned, more } = await fromHub(() => hub.searchPage(query, sourceToken, sourceNamespace, 20, page));
          const skills = owned.flatMap(skill => {
            const bound = sources.bySkillHubId(String(skill.id));
            if (skill.visibility !== 'NAMESPACE_ONLY' || !sourceCandidate(skill, recordId)) return [];
            const use = lifecycle.get(registry, skill.id);
            return [{ ...skill, ...(bound?.registry && { sourceRecordId: bound.recordId }), ...(use && { lifecycle: use }) }];
          });
          return { ...permissions, skills, more, sourceTitle };
        }
        if (onlyFavorites) {
          const skills = await fromHub(() => favoritesOf(user, query));
          return { ...permissions, skills: catalogRows(user, skills, true, false) };
        }
        await favorites.importLegacy(user);
        const readableSources = sourceNamespace ? sources.list(registry, sourceNamespace)
          .filter(source => canReadSource(user, source.recordId)) : [];
        const pages = await fromHub(() => Promise.all([
          hub.searchPage(query, readToken, namespace, 20, page),
          ...(readableSources.length
            ? [hub.searchPage(query, sourceToken, sourceNamespace, 20, page)] : []),
        ]));
        const listed = new Map(pages.flatMap(result => result.skills).map(skill => [skill.id, skill]));
        if (query && !page && !pages[1]?.more) {
          const matches = readableSources.filter(source => !listed.has(Number(source.skillHubId))
            && sourceSkillName?.(user, source.recordId)?.toLowerCase().includes(query.toLowerCase()));
          const rows = await fromHub(() => Promise.all(matches.map(source =>
            hub.get(source.namespace, source.slug, sourceToken, Number(source.skillHubId)).catch(error => {
              if (error instanceof SkillHubError && [403, 404].includes(error.status)) return null;
              throw error;
            }))));
          for (const skill of rows) if (skill) listed.set(skill.id, skill);
        }
        return { ...permissions, skills: catalogRows(user, [...listed.values()],
          permissions.canMaintain, manage && permissions.canMaintain), more: pages.some(result => result.more) };
      } catch (error) {
        if (![403, 409, 502].includes(error.status)) throw error;
        return { ...permissions, skills: [], issue: error.message, ...(sourceTitle && { sourceTitle }) };
      }
    },
    async selected(user, value) {
      const target = selection(value);
      const result = await fromHub(() => targetOf(user, target, readToken).catch(error => {
        if (error instanceof SkillHubError && error.status === 403) return null;
        throw error;
      }));
      if (!result) fail(404, '此办理方法已停用或不在你的使用范围内，请重新选择。');
      return result.skill;
    },
    async preview(user, markdown) {
      draftScope(user);
      if (typeof markdown !== 'string' || Buffer.byteLength(markdown) > 1024 * 1024) fail(400, '请选择 1 MB 以内的 SKILL.md 或填写正文');
      const preview = await fromHub(() => importer.preview(markdown));
      return { preview, missingFiles: missingSkillResources(markdown) };
    },
    async saveDraft(user, input, currentUser = () => user) {
      const { markdown, displayName, license, expectedRevision, expectedDraftId } = input;
      if (typeof markdown !== 'string' || Buffer.byteLength(markdown) > 1024 * 1024) fail(400, '请选择 1 MB 以内的 SKILL.md 或填写正文');
      const space = draftScope(user, input.recordId);
      const source = input.recordId ? '研枢需求/' + input.recordId : input.source;
      const files = missingSkillResources(markdown);
      if (files.length) fail(400, '请先补齐技能中引用的文件或把对应步骤写入正文：' + files.join('、'));
      const actor = currentUser();
      if (actor?.id !== user.id) fail(401, '请重新登录');
      draftScope(actor, input.recordId);
      const result = await fromHub(() => authoring.save({ namespace: space, markdown, source, displayName, license, expectedRevision, expectedDraftId }));
      if (result.changed) store.audit(actor.id, 'skill.draft.save', source, '成功', `保存办理方法草稿，第 ${result.revision} 次修订`);
      return result;
    },
    async drafts(user, recordId, id) {
      const space = draftScope(user, recordId);
      const belongs = draft => !recordId || draft.source === '研枢需求/' + recordId;
      async function reviewState(draft, reason = false) {
        const binding = reviewSource.get(registry, draft.namespace, draft.skillName);
        if (binding?.draftId !== draft.id || !binding.skillId) return undefined;
        const status = await review.status({ namespace: draft.namespace, slug: draft.skillName, skillId: binding.skillId, version: binding.version });
        const latest = reason && status.status === 'REJECTED' ? (await review.list('REJECTED', draft.skillName))
          .find(task => task.namespace === draft.namespace && task.skillId === binding.skillId && task.skillVersionId === status.id) : null;
        return { status: reviewView(status).status, version: binding.version, reason: latest?.reason };
      }
      return fromHub(async () => {
        if (!id) {
          const main = (await authoring.list({ namespace: space })).filter(belongs);
          const sourceDrafts = !recordId && sourceNamespace ? (await authoring.list({ namespace: sourceNamespace })).flatMap(draft => {
            if (!draft.source.startsWith('研枢需求/')) return [];
            const sourceId = draft.source.slice('研枢需求/'.length);
            return sourceId && canManageSource(user, sourceId) ? [{ ...draft, recordId: sourceId }] : [];
          }) : [];
          return { drafts: await Promise.all([...main, ...sourceDrafts].map(async draft => ({ ...draft, review: await reviewState(draft) }))) };
        }
        const saved = await authoring.read({ namespace: space, id: Number(id) });
        const draft = { ...saved, version: prepareSkillHubPackage(saved.markdown).version };
        if (!belongs(draft)) fail(404, '当前需求下没有此草稿');
        return { draft: { ...draft, review: await reviewState(draft, true) } };
      });
    },
    async submit(user, input, currentUser) {
      const space = draftScope(user, input.recordId);
      const draft = await fromHub(() => authoring.read({ namespace: space, id: Number(input.id) }));
      const recordId = input.recordId || null;
      if (recordId && draft.source !== '研枢需求/' + recordId) fail(404, '当前需求下没有此草稿');
      if (draft.revision !== input.expectedRevision) fail(409, '草稿已被修改，请重新打开');
      const { name: slug, version } = prepareSkillHubPackage(draft.markdown);
      if (!version) fail(400, '请在 SKILL.md 的 YAML 头部填写版本后保存');
      const linked = recordId && sources.byRecordId(recordId);
      if (linked && (linked.registry !== registry || linked.namespace !== space || linked.slug !== slug)) {
        fail(409, '该需求已有来源办理方法，请沿用原有英文标识修订');
      }
      const actor = currentUser();
      if (actor?.id !== user.id) fail(401, '请重新登录');
      draftScope(actor, recordId);
      const key = [registry, space, slug];
      saveReviewSource.run(...key, draft.id, recordId);
      const previous = reviewSource.get(...key);
      if (previous?.draftId !== draft.id || previous.recordId !== recordId || knownDraft.get(registry, space, draft.id)?.slug !== slug) {
        fail(409, '这个办理方法已关联其他草稿，请沿用原草稿');
      }
      if (submitting.has(draft.id)) fail(409, '此草稿正在送审，请刷新查看进度');
      submitting.add(draft.id);
      try {
        if (previous.skillId && previous.version === version && previous.revision === draft.revision) {
          const status = await fromHub(() => review.status({ namespace: space, slug, skillId: previous.skillId, version }));
          if (!['REJECTED', 'SCAN_FAILED'].includes(status.status)) return { status: reviewView(status).status };
        }
        const result = await fromHub(() => review.submit({ namespace: space, markdown: draft.markdown,
          displayName: draft.displayName, version, changelog: input.changelog,
          skillId: linked ? Number(linked.skillHubId) : previous.skillId ?? undefined }));
        updateReviewSource.run(result.skillId, result.version, draft.revision, actor.name || actor.id, ...key);
        store.audit(actor.id, 'skill.review.submit', recordId || slug, '成功', `送审办理方法 ${draft.displayName} ${result.version}`);
        return { status: reviewView(result).status };
      } finally {
        submitting.delete(draft.id);
      }
    },
    async reviews(user, id, currentUser = () => user) {
      if (!canReview(user)) fail(403, '请由办理方法发布负责人审核');
      function currentReviewer() {
        const actor = currentUser();
        if (actor?.id !== user.id) fail(401, '请重新登录');
        return actor;
      }
      if (!id) {
        const tasks = await fromHub(() => review.list('ALL'));
        const actor = currentReviewer();
        return { reviews: tasks.filter(task => canSeeReview(actor, task)).map(reviewView) };
      }
      const summary = await fromHub(() => review.summary(Number(id)));
      if (!canSeeReview(currentReviewer(), summary)) fail(404, '当前账号无法查看该审核记录');
      const task = await fromHub(() => review.read(Number(id)));
      const previousRejection = await fromHub(() => review.previousRejection(task));
      if (!canSeeReview(currentReviewer(), task)) fail(404, '当前账号无法查看该审核记录');
      const recordId = reviewRecord(task);
      const source = recordId && store.records().find(record => record.id === recordId);
      return { review: {
        ...reviewView(task), markdown: skillBody(task.markdown), changelog: task.changelog, canDecide: task.canReview,
        ...(source && { source: { id: source.id, name: source.data.nameZh || source.id } }),
        ...(previousRejection && { previousRejection }),
      } };
    },
    async decide(user, input, currentUser) {
      if (!canReview(user)) fail(403, '请由办理方法发布负责人审核');
      const task = await fromHub(() => review.summary(Number(input.id)));
      function authorize(currentTask) {
        const actor = currentUser();
        if (actor?.id !== user.id) fail(401, '请重新登录');
        if (!canSeeReview(actor, currentTask)) fail(404, '当前账号无法办理该审核');
        if (input.action === 'approve' && currentTask.namespace === sourceNamespace) {
          const recordId = reviewRecord(currentTask);
          const existing = sources.byRecordId(recordId);
          if (existing && existing.skillHubId !== String(currentTask.skillId)) fail(409, '该需求已关联其他办理方法');
        }
        return actor;
      }
      let actor = authorize(task);
      const needsSource = task.status === 'APPROVED' && input.action === 'approve' && task.namespace === sourceNamespace
        && !sources.byRecordId(reviewRecord(task));
      const result = needsSource ? task : await fromHub(() => review.decide(task.id, input.action, input.reason, currentTask => {
        actor = authorize(currentTask);
      }));
      const recordId = reviewRecord(result);
      if (!needsSource) store.audit(actor.id, 'skill.review.' + input.action, recordId || result.slug, '成功',
        `${input.action === 'approve' ? '批准发布' : '退回修订'} ${result.displayName} ${result.version}${result.reason ? '，' + result.reason : ''}`);
      if (input.action === 'approve' && result.status === 'APPROVED' && recordId) {
        sources.claim({ skillHubId: String(result.skillId), recordId, registry,
          namespace: result.namespace, slug: result.slug, registryVersionId: String(result.skillVersionId) },
        id => canReadSource(actor, id),
        () => store.audit(actor.id, 'skill.source.claim', recordId, '成功', `关联办理方法 ${result.displayName} ${result.version}`));
      }
      return { status: reviewView(result).status };
    },
    async claim(user, value, recordId, currentUser, expectedVersionId) {
      const target = selection(value);
      sourceScope(user, recordId);
      if (!sourceNamespace || target.namespace !== sourceNamespace) fail(409, '请从来源方法维护空间选择技能');
      if (!Number.isSafeInteger(expectedVersionId) || expectedVersionId < 1) fail(400, '请先查看要关联的办理方法版本');
      if (!sourceCandidate(target, recordId)) fail(409, '办理方法或来源需求已有其他关联');
      const selected = await fromHub(() => hub.get(target.namespace, target.slug, sourceToken, target.id));
      if (selected?.namespace !== sourceNamespace || selected.visibility !== 'NAMESPACE_ONLY') fail(404, '请选择来源维护空间内仅成员可见的已发布技能');
      if (selected.versionId !== expectedVersionId) fail(409, '办理方法已发布新版本，请重新查看后确认关联');
      const actor = currentUser();
      if (actor?.id !== user.id) fail(401, '请重新登录');
      draftScope(actor, recordId);
      if (!sourceCandidate(target, recordId)) fail(409, '办理方法或来源需求已有其他关联');
      if (lifecycle.get(registry, target.id)) fail(409, '此办理方法已停用或归档，请重新选择');
      return sources.claim({ skillHubId: String(selected.id), recordId, registry, namespace: selected.namespace,
        slug: selected.slug, registryVersionId: String(selected.versionId) },
        (id, published) => canClaim(actor, id, published),
        () => store.audit(actor.id, 'skill.source.claim', recordId, '成功', `关联办理方法 ${selected.namespace}/${selected.slug}，发布版本 ${selected.version}`));
    },
    async detail(user, value, recordId) {
      const target = selection(value);
      if (recordId) {
        sourceScope(user, recordId);
        if (!sourceCandidate(target, recordId)) fail(404, '当前需求无法查看该办理方法');
        const published = await fromHub(() => hub.loadPublished(target.namespace, target.slug, sourceToken, target.id));
        sourceScope(user, recordId);
        if (!published || published.visibility !== 'NAMESPACE_ONLY' || !sourceCandidate(target, recordId)) {
          fail(404, '当前需求无法查看该办理方法');
        }
        const { markdown, ...skill } = published;
        const use = lifecycle.get(registry, skill.id);
        const source = sources.bySkillHubId(String(skill.id));
        return { skill, body: skillBody(markdown), starred: false, canManage: false, lifecycle: use,
          canAssociate: !source?.registry && !use };
      }
      const result = await fromHub(() => targetOf(user, target, readToken, true));
      if (!result) fail(404, '当前账号无法查看此办理方法');
      const { skill, reader } = result;
      const canManage = canReview(user);
      const archived = skill.lifecycle?.status === 'archived';
      if (archived && !canManage) fail(404, '当前账号无法查看此办理方法');
      const published = (!skill.lifecycle || canManage)
        ? await fromHub(() => hub.loadPublished(target.namespace, target.slug, reader, target.id)) : null;
      const latest = published ? visible(user, published, true) : visible(user, skill, true);
      if (!latest || (latest.lifecycle?.status === 'archived' && !canManage)) fail(404, '当前账号无法查看此办理方法');
      const { markdown, ...detail } = latest;
      const body = (!latest.lifecycle || canManage) && markdown ? skillBody(markdown) : '';
      await favorites.importLegacy(user);
      const starred = favorites.favorite(user, target.id);
      return { skill: detail, body, starred, canManage, lifecycle: latest.lifecycle || null };
    },
    async star(user, value, method) {
      const target = selection(value);
      const result = await fromHub(() => targetOf(user, target, readToken, method === 'DELETE'));
      if (!result) fail(404, '当前账号无法使用此办理方法');
      await favorites.importLegacy(user);
      return { starred: favorites.favorite(user, target.id, method) };
    },
    async change(user, value, action, reason, currentUser, expectedVersionId) {
      const target = selection(value);
      if (!canReview(user)) fail(403, '请由办理方法发布负责人办理');
      if (!Number.isSafeInteger(expectedVersionId) || expectedVersionId < 1) fail(400, '请先查看要办理的发布版本');
      const result = await fromHub(() => targetOf(user, target, readToken, true));
      if (!result) fail(404, '当前账号无法维护此办理方法');
      if (result.skill.versionId !== expectedVersionId) fail(409, '已发布新版本 ' + result.skill.version + '，请重新核对后办理');
      const actor = currentUser();
      if (actor?.id !== user.id) fail(401, '请重新登录');
      if (!canReview(actor) || scopedSource(actor, target) === null) fail(403, '当前账号无权维护此办理方法');
      return { lifecycle: lifecycle.change({ registry, skillHubId: target.id, versionId: expectedVersionId,
        action, actor: user.id, reason }) };
    },
    /** @param {(metadata: {id: number, name: string, description: string, selected: boolean}[]) => number[] | Promise<number[]>} [choose] */
    async forTurn(user, selected, available, query, choose) {
      const picked = selected ? selection(selected) : null;
      const unavailable = () => fail(404, '当前办理方法已停用或不在你的使用范围内，请重新选用');
      try {
        const candidates = new Map();
        if (picked) {
          const current = await targetOf(user, picked, readToken).catch(error => {
            if (error instanceof SkillHubError && error.status === 403) return null;
            throw error;
          });
          if (!current) unavailable();
          candidates.set(picked.id, current.skill);
        }
        const matches = await relatedForTurn(user, query, readToken).catch(error => {
          if (picked && error instanceof SkillHubError) return [];
          throw error;
        });
        for (const skill of matches) if (!candidates.has(skill.id)) candidates.set(skill.id, skill);
        if (!candidates.size) return available;
        const metadata = [...candidates.values()].map(skill => ({
          id: skill.id, name: skill.displayName, description: skill.summary, selected: skill.id === picked?.id,
        }));
        const allowed = choose ? new Set(await choose(metadata)) : new Set(candidates.keys());
        const actual = await Promise.all([...candidates.values()].filter(target => allowed.has(target.id)).map(async target => {
          const source = scopedSource(user, target);
          if (source === null || lifecycle.get(registry, target.id)) return target.id === picked?.id ? unavailable() : null;
          const published = await hub.loadPublished(target.namespace, target.slug, source ? sourceToken : readToken, target.id)
            .catch(error => {
              if (error instanceof SkillHubError && (target.id !== picked?.id || error.status === 403)) return null;
              throw error;
            });
          const item = visible(user, published);
          const body = item && skillBody(item.markdown);
          if (!body) return target.id === picked?.id ? unavailable() : null;
          return { id: 'skillhub-' + item.id + '-' + item.versionId, name: item.displayName, description: item.summary,
            version: item.version, body, ...(item.sourceRecordId && { recordId: item.sourceRecordId }) };
        }));
        return [...actual.filter(Boolean), ...available];
      } catch (error) {
        if (!picked && (error instanceof SkillHubError || error.status === 409)) return available;
        return fromHub(() => { throw error; });
      }
    },
  };
}
