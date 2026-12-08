import { createSkillHubAccounts } from './skillhub-accounts.ts';
import { createSkillHubClient, SkillHubError } from './skillhub.ts';
import { createSkillHubAuthoring } from './skillhub-authoring.ts';
import { createSkillHubImporter, prepareSkillHubPackage } from './skillhub-import.ts';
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

export function createSkillCenter(store, { url, publicUrl = url, namespace, tokenKey, sourceNamespace, sourceToken },
  { canReadSource, canManageSource = canReadSource, canClaim }, sources = createSkillHubSources(store)) {
  const hub = createSkillHubClient(url);
  const importer = createSkillHubImporter(url);
  const authoring = createSkillHubAuthoring(url);
  const registry = new URL(url).href.replace(/\/$/u, '');
  const address = URL.parse(publicUrl);
  if (!address || !['http:', 'https:'].includes(address.protocol)
    || address.username || address.password || address.search || address.hash) fail(500, '请填写 SkillHub 的业务访问地址');
  if (typeof namespace !== 'string' || !/^[a-z0-9-]{1,64}$/u.test(namespace)) fail(500, '请配置需求分析技能所在的 SkillHub 空间');
  if ((sourceNamespace || sourceToken) && (!sourceNamespace || sourceNamespace === namespace
    || !/^[a-z0-9-]{1,64}$/u.test(sourceNamespace) || !sourceToken?.trim())) fail(500, '请设置独立的 SkillHub 来源空间和服务只读令牌');
  const hubUrl = address.href.replace(/\/$/u, '');
  const accounts = createSkillHubAccounts(store, tokenKey, registry);
  const lifecycle = createSkillUseLifecycle(store);
  const stars = {
    get: store.db.prepare('SELECT 1 AS saved FROM skill_source_stars WHERE username=? AND registry=? AND skillHubId=?'),
    list: store.db.prepare('SELECT skillHubId FROM skill_source_stars WHERE username=? AND registry=?'),
    put: store.db.prepare('INSERT OR IGNORE INTO skill_source_stars VALUES (?,?,?)'),
    drop: store.db.prepare('DELETE FROM skill_source_stars WHERE username=? AND registry=? AND skillHubId=?'),
  };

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
    return { ...skill, ...(source && { sourceRecordId: source.recordId }), ...(use && { lifecycle: use }) };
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

  function sourceStar(user, id, method) {
    const key = [user.id, registry, String(id)];
    if (method === 'PUT') stars.put.run(...key);
    if (method === 'DELETE') stars.drop.run(...key);
    return !!stars.get.get(...key);
  }

  async function favoritesOf(user, query, token, profile, cookies) {
    const scoped = sources.list(registry, sourceNamespace || '');
    const linked = stars.list.all(user.id, registry).flatMap(star => {
      const source = scoped.find(item => item.skillHubId === star.skillHubId);
      return source && canReadSource(user, source.recordId) ? [{ id: Number(source.skillHubId), namespace: source.namespace, slug: source.slug }] : [];
    });
    let favoriteCoords;
    try { favoriteCoords = await authoring.listStarred({ userId: profile.userId, namespace }, cookies || {}); }
    catch (error) { if (![401, 403].includes(error.status)) throw error; }
    const linkedItems = () => linked.map(target => targetOf(user, target, token, true));
    if (favoriteCoords) {
      const matches = await Promise.all([...favoriteCoords.map(target => targetOf(user, target, token, true)), ...linkedItems()]);
      return matches.flatMap(item => item?.skill ? [item.skill] : [])
        .filter(skill => (skill.displayName + ' ' + skill.summary + ' ' + skill.slug).toLowerCase().includes(query.toLowerCase()));
    }
    const native = [];
    for (let page = 0; ; page += 1) {
      const { skills, more } = await hub.searchPage(query, token, namespace, 20, page);
      const results = await Promise.all(skills.map(skill => hub.star(skill.id, token)));
      native.push(...skills.filter((_, index) => results[index]));
      if (!more) break;
    }
    const stored = await Promise.all(linkedItems());
    return [...native, ...stored.flatMap(item => item?.skill && (!query || (item.skill.displayName + ' ' + item.skill.summary).includes(query))
      ? [item.skill] : [])];
  }

  async function fromHub(operation) {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof SkillHubError)) throw error;
      if (error.status === 401 || error.status === 403) fail(403, '当前 SkillHub 连接无法读取技能，请核对个人令牌与空间权限');
      fail(502, '暂时无法读取 SkillHub，请稍后重试');
    }
  }

  function requireToken(user) {
    return accounts.token(user.id) || fail(409, '请先关联你的 SkillHub 账号');
  }

  function draftScope(user, recordId) {
    if (!recordId) return namespace;
    if (!sourceNamespace) fail(409, '来源办理方法的维护空间尚未开通');
    if (!canManageSource(user, recordId)) fail(403, '当前账号无权维护此需求的办理方法');
    return sourceNamespace;
  }

  async function draftAccess(user, operation) {
    const token = requireToken(user);
    const profile = await fromHub(() => hub.whoami(token));
    if (!profile.canImport) fail(403, '请使用有技能提交权限的个人令牌');
    try { return await operation(profile.userId); }
    catch (error) {
      if (error instanceof SkillHubError && [401, 403].includes(error.status)) fail(403, '请使用已关联的账号登录 SkillHub 后办理草稿');
      return fromHub(() => { throw error; });
    }
  }

  return {
    async visibleRecent(user, ids) {
      const token = accounts.token(user.id);
      if (!token || !ids.size) return new Set();
      try {
        const visibleIds = new Set();
        for (let page = 0; ; page += 1) {
          const { skills, more } = await hub.searchPage('', token, namespace, 60, page);
          for (const skill of skills) {
            const id = String(skill.id);
            if (ids.has(id) && visible(user, skill, true)) visibleIds.add(id);
          }
          if (!more || visibleIds.size === ids.size) break;
        }
        const linked = await Promise.all(sources.list(registry, sourceNamespace || '')
          .filter(source => ids.has(source.skillHubId) && canReadSource(user, source.recordId))
          .map(source => targetOf(user, { id: Number(source.skillHubId), namespace: source.namespace, slug: source.slug }, token, true)
            .catch(error => {
              if (error instanceof SkillHubError && [401, 403].includes(error.status)) return null;
              throw error;
            })));
        for (const item of linked) if (item) visibleIds.add(String(item.skill.id));
        return visibleIds;
      } catch (error) {
        if (error instanceof SkillHubError) return new Set();
        throw error;
      }
    },
    async list(user, query, recordId, favorites, cookies) {
      const account = accounts.profile(user.id);
      try {
        if (!account) return { hubUrl, account, skills: [] };
        const token = requireToken(user);
        const profile = await fromHub(() => hub.whoami(token));
        if (recordId) {
          if (!sourceNamespace) fail(409, '来源办理方法的维护空间尚未开通');
          if (!canManageSource(user, recordId)) fail(403, '当前账号无权认领该需求的办理方法');
          const owned = await fromHub(() => hub.search(query, token, sourceNamespace));
          const skills = owned.flatMap(skill => {
            const bound = sources.bySkillHubId(String(skill.id));
            if (skill.namespace !== sourceNamespace || skill.visibility !== 'NAMESPACE_ONLY' || (bound && bound.recordId !== recordId)) return [];
            return [{ ...skill, ...(bound && { sourceRecordId: bound.recordId }) }];
          });
          return { hubUrl, account, canImport: Boolean(profile.canImport), skills };
        }
        const [skills, manageMarket, manageSources] = await fromHub(() => Promise.all([
          favorites ? favoritesOf(user, query, token, profile, cookies) : lookup(user, query, token),
          hub.manages(namespace, token), sourceNamespace ? hub.manages(sourceNamespace, token) : false,
        ]));
        const available = skills.map(skill => visible(user, skill, skill.namespace === namespace ? manageMarket : manageSources)).filter(Boolean);
        return { hubUrl, account, canImport: Boolean(profile.canImport), canMaintain: manageMarket || manageSources,
          skills: available };
      } catch (error) {
        if (![403, 409, 502].includes(error.status)) throw error;
        return { hubUrl, account, skills: [], issue: error.message };
      }
    },
    async connect(user, value, currentUser) {
      const token = typeof value === 'string' ? value.trim() : '';
      if (!token || token.length > 1024 || /[\r\n]/u.test(token)) fail(400, '请填写 SkillHub 个人令牌');
      const profile = await fromHub(() => hub.whoami(token));
      await fromHub(() => hub.search('', token, namespace));
      if (currentUser()?.id !== user.id) fail(401, '请重新登录');
      return { account: accounts.connect(user.id, profile, token) };
    },
    disconnect(user) {
      accounts.disconnect(user.id);
      return { account: null };
    },
    async preview(user, markdown) {
      if (typeof markdown !== 'string' || Buffer.byteLength(markdown) > 1024 * 1024) fail(400, '请选择 1 MB 以内的 SKILL.md 或填写正文');
      const token = requireToken(user);
      const preview = await fromHub(() => importer.preview(markdown, token));
      const { zip } = prepareSkillHubPackage(markdown);
      return { preview, bundle: Buffer.from(zip).toString('base64'), missingFiles: missingSkillResources(markdown) };
    },
    async saveDraft(user, input, cookies, currentUser = () => user) {
      const { markdown, displayName, license, expectedRevision } = input;
      if (typeof markdown !== 'string' || Buffer.byteLength(markdown) > 1024 * 1024) fail(400, '请选择 1 MB 以内的 SKILL.md 或填写正文');
      const space = draftScope(user, input.recordId);
      const source = input.recordId ? '研枢需求/' + input.recordId : input.source;
      const files = missingSkillResources(markdown);
      if (files.length) fail(400, '请先补齐技能中引用的文件或把对应步骤写入正文：' + files.join('、'));
      return draftAccess(user, userId => {
        const actor = currentUser();
        if (actor?.id !== user.id) fail(401, '请重新登录');
        if (draftScope(actor, input.recordId) !== space) fail(403, '当前账号无权维护此需求的办理方法');
        return authoring.save({ userId, namespace: space, markdown, source, displayName, license, expectedRevision }, cookies);
      });
    },
    async drafts(user, recordId, id, cookies) {
      const space = draftScope(user, recordId);
      const belongs = draft => !recordId || draft.source === '研枢需求/' + recordId;
      return draftAccess(user, async userId => {
        if (!id) return { drafts: (await authoring.list({ userId, namespace: space }, cookies)).filter(belongs) };
        const draftId = Number(id);
        if (!Number.isSafeInteger(draftId) || draftId < 1) fail(400, '请选择一份 SkillHub 草稿');
        const draft = await authoring.read({ userId, namespace: space, id: draftId }, cookies);
        if (!belongs(draft)) fail(404, '当前需求下没有此草稿');
        return { draft };
      });
    },
    async claim(user, value, recordId, currentUser) {
      const target = selection(value);
      const token = requireToken(user);
      if (!sourceNamespace || target.namespace !== sourceNamespace) fail(409, '请从来源方法维护空间选择技能');
      const selected = await fromHub(() => hub.get(target.namespace, target.slug, token, target.id));
      if (selected?.namespace !== sourceNamespace || selected.visibility !== 'NAMESPACE_ONLY') fail(404, '请选择来源维护空间内仅成员可见的已发布技能');
      if (!selected.canManageLifecycle) fail(403, '请由该技能的维护人关联来源需求');
      const actor = currentUser();
      if (actor?.id !== user.id) fail(401, '请重新登录');
      return sources.claim({ skillHubId: String(selected.id), recordId, registry, namespace: selected.namespace,
        slug: selected.slug, registryVersionId: String(selected.versionId) },
        (id, published) => canClaim(actor, id, published),
        () => store.audit(actor.id, 'skill.source.claim', recordId, '成功', `关联办理方法 ${selected.namespace}/${selected.slug}，发布版本 ${selected.version}`));
    },
    async detail(user, value) {
      const target = selection(value);
      const token = requireToken(user);
      const result = await fromHub(() => targetOf(user, target, token, true));
      if (!result) fail(404, '当前账号无法查看此办理方法');
      const { skill, reader, source } = result;
      const canManage = await fromHub(() => hub.manages(target.namespace, token));
      const archived = skill.lifecycle?.status === 'archived';
      if (archived && !canManage) fail(404, '当前账号无法查看此办理方法');
      const body = !skill.lifecycle || canManage
        ? skillBody((await fromHub(() => hub.loadPublished(target.namespace, target.slug, reader, target.id)))?.markdown || '') : '';
      const starred = source ? sourceStar(user, target.id) : await fromHub(() => hub.star(target.id, token));
      return { skill, body, starred, canManage, lifecycle: skill.lifecycle || null };
    },
    async star(user, value, method) {
      const target = selection(value);
      const token = requireToken(user);
      const result = await fromHub(() => targetOf(user, target, token, method === 'DELETE'));
      if (!result) fail(404, '当前账号无法使用此办理方法');
      return { starred: result.source ? sourceStar(user, target.id, method) : await fromHub(() => hub.star(target.id, token, method)) };
    },
    async change(user, value, action, reason, currentUser) {
      const target = selection(value);
      const token = requireToken(user);
      if (!await fromHub(() => hub.manages(target.namespace, token))) fail(403, '请由该空间的发布负责人办理');
      const result = await fromHub(() => targetOf(user, target, token, true));
      if (!result) fail(404, '当前账号无法维护此办理方法');
      if (currentUser()?.id !== user.id) fail(401, '请重新登录');
      return { lifecycle: lifecycle.change({ registry, skillHubId: target.id, versionId: result.skill.versionId,
        action, actor: user.id, reason }) };
    },
    /** @param {(metadata: {id: number, name: string, description: string, selected: boolean}[]) => number[] | Promise<number[]>} [choose] */
    async forTurn(user, selected, available, query, choose) {
      const picked = selected ? selection(selected) : null;
      const unavailable = () => fail(404, '当前办理方法已停用或不在你的使用范围内，请重新选用');
      try {
        const token = picked ? requireToken(user) : accounts.token(user.id);
        if (!token) return available;
        const candidates = new Map();
        if (picked) {
          if (picked.namespace === sourceNamespace) {
            const profile = await hub.whoami(token);
            if (profile.userId !== accounts.profile(user.id)?.userId) fail(403, '请重新关联你的 SkillHub 账号');
          }
          const current = await targetOf(user, picked, token).catch(error => {
            if (error instanceof SkillHubError && error.status === 403) return null;
            throw error;
          });
          if (!current) unavailable();
          candidates.set(picked.id, current.skill);
        }
        const matches = await relatedForTurn(user, query, token).catch(error => {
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
          const published = await hub.loadPublished(target.namespace, target.slug, source ? sourceToken : token, target.id)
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
