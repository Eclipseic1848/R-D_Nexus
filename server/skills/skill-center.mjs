import { createSkillHubClient, SkillHubError } from './skillhub.ts';
import { createSkillHubAuthoring } from './skillhub-authoring.ts';
import { createSkillHubImporter, prepareSkillHubPackage } from './skillhub-import.ts';
import { createSkillHubReview } from './skillhub-review.ts';
import { createSkillHubSession } from './skillhub-session.ts';
import { createSkillFavorites } from './skill-favorites.ts';
import { createSkillHubSources } from './skillhub-sources.ts';
import { createSkillUseLifecycle } from './skill-use-lifecycle.ts';
import { chooseTurnSkills } from './skill-selection.mjs';
import { createSkillScopes, readSkillScopes, skillAssistantOptions, skillSupportsAssistant, withSkillScopes } from './skill-scopes.mjs';

const decomposition = 'requirement-decomposition';
const analysisMethods = [decomposition, 'capability-matching'];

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
  { canReadSource, canManageSource = canReadSource, canClaim, canImport, canReview, sourceSkillName, publishedSources, maintainerName }, sources = createSkillHubSources(store)) {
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
  const scopes = createSkillScopes(store.db, registry);
  const reviewSource = store.db.prepare('SELECT recordId,draftId,skillId,version,revision,submitter FROM skill_review_sources WHERE registry=? AND namespace=? AND slug=?');
  const knownDraft = store.db.prepare('SELECT slug FROM skill_review_sources WHERE registry=? AND namespace=? AND draftId=?');
  const saveReviewSource = store.db.prepare('INSERT OR IGNORE INTO skill_review_sources(registry,namespace,slug,draftId,recordId) VALUES (?,?,?,?,?)');
  const updateReviewSource = store.db.prepare('UPDATE skill_review_sources SET skillId=?,version=?,revision=?,submitter=? WHERE registry=? AND namespace=? AND slug=?');
  const submitting = new Set();
  const favorites = createSkillFavorites(store, { registry, namespace, tokenKey, hub });
  const pendingPickers = new Map();

  // 仅主目录中经研枢送审的指定条目可作为默认方法，不能按同名来源或旧版缺省范围放行。
  function analysisMethodId(slug) {
    const binding = reviewSource.get(registry, namespace, slug);
    return binding?.recordId === null ? binding.skillId : null;
  }
  function analysisDefault(skill) {
    return skill.namespace === namespace && analysisMethods.includes(skill.slug) && !skill.lifecycle
      && !!skill.assistantScenarios?.analysis && skillSupportsAssistant(skill, 'analysis')
      && skill.id === analysisMethodId(skill.slug);
  }

  async function withAnalysisDefaults(rows, assistant, query = '', onUnavailable) {
    if (assistant !== 'analysis') return rows;
    const extra = await Promise.all(analysisMethods.map(async slug => {
      const id = analysisMethodId(slug);
      if (!id || rows.some(row => row.id === id) || lifecycle.get(registry, id)) return;
      try {
        const skill = await hub.get(namespace, slug, readToken, id);
        if (skill?.namespace === namespace && skill.slug === slug
          && [skill.displayName, skill.summary, slug].join(' ').toLowerCase().includes(query.toLowerCase())) return skill;
      } catch (error) {
        // 默认方法暂不可见时，其余方法和普通需求分析仍可用。
        if (!(error instanceof SkillHubError)) throw error;
        if (![403, 404].includes(error.status)) onUnavailable?.();
      }
    }));
    return [...rows, ...extra.filter(Boolean)];
  }

  // 只在一段同步筛选内共用可读来源，外部请求返回后重新核对。纯公共目录不读取需求。
  function sourceBatch(user) {
    let entries;
    const published = () => entries ??= publishedSources(user);
    return {
      canRead: id => publishedSources ? published().has(id) : canReadSource(user, id),
      name: id => publishedSources ? published().get(id) : sourceSkillName?.(user, id),
    };
  }

  function scopedSource(user, target, batch = sourceBatch(user)) {
    const source = sources.bySkillHubId(String(target.id));
    if (target.namespace === namespace) return source ? null : undefined;
    if (!source || !sourceNamespace || target.namespace !== sourceNamespace || !sourceToken
      || source.registry !== registry || source.namespace !== target.namespace || source.slug !== target.slug
      || !batch.canRead(source.recordId)) return null;
    return source;
  }

  function visible(user, skill, includePaused = false, batch = sourceBatch(user)) {
    if (!skill) return null;
    const source = scopedSource(user, skill, batch);
    if (source === null) return null;
    if (source && skill.visibility !== 'NAMESPACE_ONLY') return null;
    const use = lifecycle.get(registry, skill.id);
    if (use && !includePaused) return null;
    const displayName = source && (!skill.displayName || skill.displayName === skill.slug)
      ? batch.name(source.recordId) || skill.displayName || skill.slug : skill.displayName || skill.slug;
    const { assistantScopes, assistantScenarios } = scopes.get(skill.id, skill.versionId);
    return { ...skill, displayName, assistantScopes, assistantScenarios, ownerDisplayName: maintainerName || '系统管理员',
      ...(source && { sourceRecordId: source.recordId }), ...(use && { lifecycle: use }) };
  }

  async function targetOf(user, target, token, includePaused = false) {
    const source = scopedSource(user, target);
    if (source === null) return null;
    const reader = source ? sourceToken : token;
    const skill = visible(user, await hub.get(target.namespace, target.slug, reader, target.id), includePaused);
    return skill && { skill, reader, source };
  }

  function catalogRows(user, skills, includePaused, includeArchived) {
    const batch = sourceBatch(user);
    return skills.map(skill => visible(user, skill, includePaused, batch))
      .filter(skill => skill && (includeArchived || skill.lifecycle?.status !== 'archived'))
      .map(skill => ({ ...skill, starred: favorites.favorite(user, skill.id), ...(analysisDefault(skill) && { analysisDefault: true }) }));
  }

  async function linkedSkills(user, scoped, ignoredStatuses) {
    const before = sourceBatch(user);
    const targets = scoped.map(source => ({ id: Number(source.skillHubId), namespace: source.namespace, slug: source.slug }))
      .filter(target => scopedSource(user, target, before));
    const rows = await Promise.all(targets.map(target => hub.get(target.namespace, target.slug, sourceToken, target.id)
      .catch(error => {
        if (error instanceof SkillHubError && ignoredStatuses.includes(error.status)) return null;
        throw error;
      })));
    const current = sourceBatch(user);
    return rows.map(row => visible(user, row, true, current)).filter(Boolean);
  }

  async function favoritesOf(user, query) {
    await favorites.importLegacy(user);
    const saved = favorites.ids(user);
    if (!saved.size) return [];
    // 来源技能单独核对，目录中找齐其余收藏后无需继续翻页。
    const scoped = sources.list(registry, sourceNamespace || '').filter(source => saved.delete(source.skillHubId));
    const native = [];
    for (let page = 0; saved.size; page += 1) {
      const { skills, more } = await hub.searchPage(query, readToken, namespace, 60, page);
      native.push(...skills.filter(skill => saved.delete(String(skill.id))));
      if (!more) break;
    }
    const linked = await linkedSkills(user, scoped, [403]);
    return [...native, ...linked.filter(skill => (skill.displayName + ' ' + skill.summary + ' ' + skill.slug)
      .toLowerCase().includes(query.toLowerCase()))];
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

  function eligible(user, row, assistantKey, batch) {
    const skill = row && visible(user, row, false, batch);
    if (!skill || !skillSupportsAssistant(skill, assistantKey)) return null;
    return favorites.favorite(user, skill.id) || (assistantKey === 'analysis' && analysisDefault(skill)) ? skill : null;
  }

  async function selectable(user, assistantKey = 'analysis', query = '', onUnavailable) {
    const rows = await withAnalysisDefaults(await fromHub(() => favoritesOf(user, query)), assistantKey, query, onUnavailable);
    const batch = sourceBatch(user);
    return rows.map(row => eligible(user, row, assistantKey, batch)).filter(Boolean)
      .map(skill => ({ ...skill, starred: favorites.favorite(user, skill.id) }));
  }

  async function selectedForAssistant(user, value, assistantKey = 'analysis') {
    const target = selection(value);
    await favorites.importLegacy(user);
    const found = await fromHub(() => targetOf(user, target, readToken, true).catch(error => {
      if (error instanceof SkillHubError && error.status === 403) return null;
      throw error;
    }));
    if (!found || found.skill.slug !== target.slug || found.skill.namespace !== target.namespace) {
      fail(404, '此办理方法已不可用或来源权限已变更，请重新选择。');
    }
    if (found.skill.lifecycle) fail(404, '此办理方法已停用或归档，请重新选择。');
    if (!favorites.favorite(user, target.id) && !(assistantKey === 'analysis' && analysisDefault(found.skill))) {
      fail(409, '请先在技能广场收藏并启用此办理方法。');
    }
    if (!skillSupportsAssistant(found.skill, assistantKey)) fail(409, '此办理方法不适用当前助手，请重新选择。');
    return found.skill;
  }

  async function selectForTurn(user, { assistantKey = 'analysis', skill = '', skillMode = skill ? 'manual' : 'auto',
    query = '', choose, history = [], materials = [], attachmentOnly, runtimeOptions, currentUser = () => user, onQuestion, onDecision } = {}) {
    if (skillMode === 'none') return [];
    if (!['auto', 'manual'].includes(skillMode)) fail(400, '请选择本轮使用办理方法的方式。');
    const manual = skillMode === 'manual';
    let rows, partial = false, invalid = false;
    try {
      rows = manual ? [await selectedForAssistant(user, skill, assistantKey)] : await selectable(user, assistantKey, '', () => { partial = true; });
    } catch (error) {
      if (!manual && error.status === 502) { onDecision?.({ reason: 'unavailable' }); return []; }
      throw error;
    }
    if (!rows.length) {
      onDecision?.(partial ? { reason: 'unavailable' } : { reason: 'empty', count: 0 });
      return [];
    }
    const metadata = rows.map(item => ({ id: item.id, name: item.displayName,
      description: item.assistantScenarios?.[assistantKey] || item.summary, selected: manual }));
    // 首轮只交材料时先拆分。另有个人方法仍按场景判断，不能仅因上传了文件就做能力匹配。
    const split = !manual && assistantKey === 'analysis' && attachmentOnly && !history.length && materials.length
      && rows.find(item => item.slug === decomposition && analysisDefault(item));
    let decision = { ids: [split ? split.id : rows[0].id] };
    if (!manual && !(split && rows.every(analysisDefault))) {
      const words = [...new Intl.Segmenter('zh', { granularity: 'word' }).segment(query.slice(0, 1000).toLowerCase())];
      const terms = new Set(words.filter(word => word.isWordLike && word.segment.length >= 2).map(word => word.segment));
      const ranked = metadata.map(item => {
        const description = (item.name + ' ' + item.description).toLowerCase();
        return { item, score: [...terms].filter(term => description.includes(term)).length };
      }).sort((left, right) => right.score - left.score).map(row => row.item);
      decision = choose ? await choose(ranked) : await chooseTurnSkills(ranked, { assistantKey, message: query, history, materials, onInvalid: () => { invalid = true; } }, runtimeOptions);
    }
    const actor = currentUser();
    if (actor?.id !== user.id) fail(401, '请重新登录。');
    if (manual && !eligible(actor, rows[0], assistantKey)) {
      fail(409, '此办理方法的收藏或来源权限已变化，请重新选择。');
    }
    const picked = Array.isArray(decision) ? decision : decision.ids;
    const ids = new Set(split ? [split.id, ...picked] : picked);
    if (decision.question && !ids.size) onQuestion?.(decision.question, decision.runtime);
    onDecision?.({ count: rows.length, reason: manual ? 'manual' : split ? 'upload'
      : ids.size ? 'auto' : decision.question ? 'clarify' : invalid ? 'invalid' : 'unmatched',
      ...(partial && { partial }) });
    const candidates = new Map(rows.map(item => [item.id, item]));
    return [...ids].map(id => candidates.get(id)).filter(item => item && eligible(actor, item, assistantKey)).map(item => {
      const useDefault = assistantKey === 'analysis' && analysisDefault(item);
      function mayRead(row) {
        const reader = currentUser();
        if (reader?.id !== user.id || row.namespace !== item.namespace || row.slug !== item.slug
          || row.id !== item.id || row.versionId !== item.versionId) return false;
        const current = eligible(reader, row, assistantKey);
        return !!current && (!useDefault || analysisDefault(current));
      }
      const reader = item.namespace === sourceNamespace ? sourceToken : readToken;
      function unavailable() {
        fail(409, '此办理方法的收藏、发布版本或来源权限已变化，请重新选择。');
      }
      async function readPublished() {
        const published = await fromHub(() => hub.loadPublished(item.namespace, item.slug, reader, item.id, mayRead));
        if (!published || !mayRead(published)) unavailable();
        return skillBody(published.markdown);
      }
      // 每轮选用时新建闭包。并发调用和格式纠正共用首次读取，失败后允许重新读取。
      let reading;
      return { id: 'skillhub-' + item.id + '-' + item.versionId, slug: item.slug, name: item.displayName, description: item.summary,
        ...(assistantKey === 'analysis' && { analysisDefault: useDefault }),
        version: item.version, ...(item.sourceRecordId && { recordId: item.sourceRecordId }),
        async loadBody() {
          if (!mayRead(item)) unavailable();
          if (assistantKey !== 'analysis') return readPublished();
          if (reading) {
            await reading;
            if (!mayRead(item)) unavailable();
            const current = await fromHub(() => hub.get(item.namespace, item.slug, reader, item.id));
            if (!current || !mayRead(current)) unavailable();
            // 仍可使用原版本，模型上下文已有正文，本次不重复发送。
            return null;
          }
          reading = readPublished();
          try { return await reading; }
          catch (error) { reading = undefined; throw error; }
        } };
    });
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

  function reviewStatus(phase, recordId) {
    if (phase === 'APPROVED' || phase === 'PUBLISHED') {
      return recordId && !sources.byRecordId(recordId)?.registry ? 'PENDING_SOURCE_LINK' : 'PUBLISHED';
    }
    return phase === 'PENDING_REVIEW' ? 'PENDING' : phase;
  }

  function reviewView(task) {
    const phase = task.status === 'PENDING' && ['SCANNING', 'SCAN_FAILED'].includes(task.versionStatus) ? task.versionStatus : task.status;
    const binding = task.namespace && task.slug && reviewSource.get(registry, task.namespace, task.slug);
    return { id: task.id, skillName: task.slug, displayName: task.displayName, version: task.version,
      status: reviewStatus(phase, binding?.recordId), submittedAt: task.submittedAt, reason: task.reason,
      ...(binding && binding.version === task.version && { submitter: binding.submitter }) };
  }

  return {
    async picker(user, assistant, currentUser = () => user) {
      if (!skillAssistantOptions.some(option => option.id === assistant)) fail(400, '请选择研枢中的助手');
      // 只共用同一账号尚未完成的目录读取，返回前逐项重验当前来源权限、收藏和适用助手。
      const pending = pendingPickers.get(user.id) ?? { saved: fromHub(() => favoritesOf(user, '')) };
      pendingPickers.set(user.id, pending);
      if (assistant === 'analysis') pending.analysis ??= pending.saved.then(rows => withAnalysisDefaults(rows, assistant));
      const request = assistant === 'analysis' ? pending.analysis : pending.saved;
      const rows = await request.finally(() => {
        if (pendingPickers.get(user.id) === pending && (!pending.analysis || pending.analysis === request)) pendingPickers.delete(user.id);
      });
      const actor = currentUser();
      if (actor?.id !== user.id) fail(401, '请重新登录');
      const batch = sourceBatch(actor);
      const skills = rows.map(row => eligible(actor, row, assistant, batch)).filter(Boolean)
        .map(({ id, namespace: space, slug, displayName, version }) => ({ id, namespace: space, slug, displayName, version }));
      return { skills };
    },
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
        const scoped = sources.list(registry, sourceNamespace || '').filter(source => ids.has(source.skillHubId));
        const linked = await linkedSkills(user, scoped, [401, 403]);
        for (const skill of linked) visibleIds.add(String(skill.id));
        return visibleIds;
      } catch (error) {
        if (error instanceof SkillHubError) fail(502, '暂时无法读取近期使用');
        throw error;
      }
    },
    async list(user, query, recordId, onlyFavorites, page = 0, manage = false, assistant = '') {
      const permissions = { canImport: canImport(user), canMaintain: canReview(user), assistantOptions: skillAssistantOptions };
      if (assistant && !skillAssistantOptions.some(option => option.id === assistant)) fail(400, '请选择研枢中的助手');
      const matching = skill => !assistant || (!skill.lifecycle && skillSupportsAssistant(skill, assistant));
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
          return { ...permissions, hasFavorites: favorites.ids(user).size > 0, skills: catalogRows(user, skills, true, true).filter(matching) };
        }
        await favorites.importLegacy(user);
        const before = sourceBatch(user);
        const readableSources = sourceNamespace ? sources.list(registry, sourceNamespace)
          .filter(source => before.canRead(source.recordId)) : [];
        const pages = await fromHub(() => Promise.all([
          hub.searchPage(query, readToken, namespace, 20, page),
          ...(readableSources.length
            ? [hub.searchPage(query, sourceToken, sourceNamespace, 20, page)] : []),
        ]));
        const listed = new Map(pages.flatMap(result => result.skills).map(skill => [skill.id, skill]));
        if (query && !page && !pages[1]?.more) {
          const current = sourceBatch(user);
          const matches = readableSources.filter(source => !listed.has(Number(source.skillHubId))
            && current.name(source.recordId)?.toLowerCase().includes(query.toLowerCase()));
          const rows = await fromHub(() => Promise.all(matches.map(source =>
            hub.get(source.namespace, source.slug, sourceToken, Number(source.skillHubId)).catch(error => {
              if (error instanceof SkillHubError && [403, 404].includes(error.status)) return null;
              throw error;
            }))));
          for (const skill of rows) if (skill) listed.set(skill.id, skill);
        }
        return { ...permissions, hasFavorites: favorites.ids(user).size > 0, skills: catalogRows(user, [...listed.values()],
          permissions.canMaintain, manage && permissions.canMaintain).filter(matching), more: pages.some(result => result.more) };
      } catch (error) {
        if (![403, 409, 502].includes(error.status)) throw error;
        return { ...permissions, skills: [], issue: error.message, ...(sourceTitle && { sourceTitle }) };
      }
    },
    selected: selectedForAssistant, selectable, selectForTurn,
    async preview(user, markdown) {
      draftScope(user);
      if (typeof markdown !== 'string' || Buffer.byteLength(markdown) > 1024 * 1024) fail(400, '请选择 1 MB 以内的 SKILL.md 或填写正文');
      const preview = await fromHub(() => importer.preview(markdown));
      const scope = readSkillScopes(markdown);
      return { preview, missingFiles: missingSkillResources(markdown), scope, assistantOptions: skillAssistantOptions };
    },
    async saveDraft(user, input, currentUser = () => user) {
      const { displayName, license, expectedRevision, expectedDraftId } = input;
      let { markdown } = input;
      if (typeof markdown !== 'string' || Buffer.byteLength(markdown) > 1024 * 1024) fail(400, '请选择 1 MB 以内的 SKILL.md 或填写正文');
      const space = draftScope(user, input.recordId);
      if (input.assistantScenarios !== undefined) markdown = withSkillScopes(markdown, input.assistantScenarios, input.capabilityChanges);
      const scope = readSkillScopes(markdown);
      const source = input.recordId ? '研枢需求/' + input.recordId : input.source;
      const files = missingSkillResources(markdown);
      if (files.length) fail(400, '请先补齐技能中引用的文件或把对应步骤写入正文：' + files.join('、'));
      const actor = currentUser();
      if (actor?.id !== user.id) fail(401, '请重新登录');
      draftScope(actor, input.recordId);
      const result = await fromHub(() => authoring.save({ namespace: space, markdown, source, displayName, license, expectedRevision, expectedDraftId }));
      if (result.changed) store.audit(actor.id, 'skill.draft.save', source, '成功', `保存办理方法草稿，第 ${result.revision} 次修订`);
      return { ...result, scope, markdown };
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
        return { status: reviewStatus(status.status, binding.recordId), version: binding.version, reason: latest?.reason };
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
        return { draft: { ...draft, scope: readSkillScopes(draft.markdown), review: await reviewState(draft, true) } };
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
          if (!['REJECTED', 'SCAN_FAILED'].includes(status.status)) return { status: reviewStatus(status.status, recordId) };
        }
        const result = await fromHub(() => review.submit({ namespace: space, markdown: draft.markdown,
          displayName: draft.displayName, version, changelog: input.changelog,
          skillId: linked ? Number(linked.skillHubId) : previous.skillId ?? undefined }));
        updateReviewSource.run(result.skillId, result.version, draft.revision, actor.name || actor.id, ...key);
        store.audit(actor.id, 'skill.review.submit', recordId || slug, '成功', `送审办理方法 ${draft.displayName} ${result.version}`);
        return { status: reviewStatus(result.status, recordId) };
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
      const scope = readSkillScopes(task.markdown) || scopes.get(task.skillId, task.skillVersionId);
      const previous = task.status === 'PENDING' && task.previous;
      return { review: {
        ...reviewView(task), markdown: skillBody(task.markdown), changelog: task.changelog, canDecide: task.canReview,
        scope, ...(previous && { previousScope: scopes.get(task.skillId, previous.id), previousVersion: previous.version }),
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
      if (input.action === 'approve' && task.status === 'PENDING') {
        const candidate = await fromHub(() => review.read(task.id));
        actor = authorize(candidate);
        scopes.prepare(candidate.skillId, candidate.skillVersionId, readSkillScopes(candidate.markdown));
      }
      const result = await fromHub(() => review.decide(task.id, input.action, input.reason, currentTask => {
        actor = authorize(currentTask);
      }));
      if (input.action === 'approve') pendingPickers.clear();
      const recordId = reviewRecord(result);
      const status = reviewStatus(result.status, recordId);
      const action = input.action === 'reject' ? '退回修订' : status === 'PENDING_SOURCE_LINK' ? '通过审核，待关联来源' : '批准发布';
      store.audit(actor.id, 'skill.review.' + input.action, recordId || result.slug, '成功',
        `${action} ${result.displayName} ${result.version}${result.reason ? '，' + result.reason : ''}`);
      return { status };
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
      await favorites.importLegacy(user);
      const starred = favorites.favorite(user, target.id);
      const archived = skill.lifecycle?.status === 'archived';
      if (archived && !canManage && !starred) fail(404, '当前账号无法查看此办理方法');
      const published = (!skill.lifecycle || canManage || (archived && starred))
        ? await fromHub(() => hub.loadPublished(target.namespace, target.slug, reader, target.id)) : null;
      const latest = published ? visible(user, published, true) : visible(user, skill, true);
      if (!latest || (latest.lifecycle?.status === 'archived' && !canManage && !starred)) fail(404, '当前账号无法查看此办理方法');
      const { markdown, ...detail } = latest;
      const body = markdown ? skillBody(markdown) : '';
      return { skill: analysisDefault(detail) ? { ...detail, analysisDefault: true } : detail,
        body, starred, canManage, lifecycle: latest.lifecycle || null };
    },
    async star(user, value, method) {
      const target = selection(value);
      const result = await fromHub(() => targetOf(user, target, readToken, method === 'DELETE'));
      if (!result) fail(404, '当前账号无法使用此办理方法');
      await favorites.importLegacy(user);
      const starred = favorites.favorite(user, target.id, method);
      if (method === 'PUT' || method === 'DELETE') pendingPickers.delete(user.id);
      return { starred };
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
  };
}
