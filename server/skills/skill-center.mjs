import { createSkillHubAccounts } from './skillhub-accounts.ts';
import { createSkillHubClient, SkillHubError } from './skillhub.ts';
import { createSkillHubImporter, prepareSkillHubPackage } from './skillhub-import.ts';
import { createSkillHubSources } from './skillhub-sources.ts';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function selection(value) {
  const parts = typeof value === 'string' && /^(\d{1,15})\/([a-z0-9-]{1,64})\/([a-z0-9-]{1,64})$/u.exec(value);
  if (!parts || !Number(parts[1])) fail(400, '请选择一个办理方法');
  return { id: Number(parts[1]), namespace: parts[2], slug: parts[3] };
}

export function createSkillCenter(store, { url, publicUrl = url, namespace, tokenKey }, { canReadSource, canClaim }, sources = createSkillHubSources(store)) {
  const hub = createSkillHubClient(url);
  const importer = createSkillHubImporter(url);
  const address = URL.parse(publicUrl);
  if (!address || !['http:', 'https:'].includes(address.protocol)
    || address.username || address.password || address.search || address.hash) fail(500, '请填写 SkillHub 的业务访问地址');
  if (typeof namespace !== 'string' || !/^[a-z0-9-]{1,64}$/u.test(namespace)) fail(500, '请配置需求分析技能所在的 SkillHub 空间');
  const hubUrl = address.href.replace(/\/$/u, '');
  const accounts = createSkillHubAccounts(store, tokenKey, new URL(url).href);

  function visible(user, skill) {
    if (!skill || skill.namespace !== namespace) return null;
    const source = sources.bySkillHubId(String(skill.id));
    if (source && !canReadSource(user, source.recordId)) return null;
    return source ? { ...skill, sourceRecordId: source.recordId } : skill;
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

  return {
    async list(user, query) {
      const account = accounts.profile(user.id);
      try {
        if (!account) return { hubUrl, account, skills: [] };
        const token = requireToken(user);
        const [skills, profile] = await fromHub(() => Promise.all([hub.search(query, token, namespace), hub.whoami(token)]));
        return { hubUrl, account, canImport: Boolean(profile.canImport), skills: skills.map(skill => visible(user, skill)).filter(Boolean) };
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
      return { preview, bundle: Buffer.from(zip).toString('base64') };
    },
    async claim(user, value, recordId, currentUser) {
      const target = selection(value);
      const token = requireToken(user);
      const selected = await fromHub(() => hub.get(target.namespace, target.slug, token, target.id));
      if (!visible(user, selected)) fail(404, '未找到可认领的已发布办理方法');
      if (!selected.canManageLifecycle) fail(403, '请由该技能的维护人关联来源需求');
      const actor = currentUser();
      if (actor?.id !== user.id) fail(401, '请重新登录');
      return sources.claim({ skillHubId: String(selected.id), recordId },
        (id, published) => canClaim(actor, id, published));
    },
    async forTurn(user, selected, available, query) {
      const picked = selected && selection(selected);
      try {
        const token = picked ? requireToken(user) : accounts.token(user.id);
        if (!token) return available;
        const terms = Array.from(new Intl.Segmenter('zh', { granularity: 'word' }).segment(query.slice(0, 1000)))
          .filter(term => term.isWordLike && term.segment.length >= 2).map(term => term.segment);
        const found = picked ? [] : await hub.search([...new Set(terms)].slice(-6).join(' '), token, namespace);
        const score = skill => new Set(terms.filter(term => (skill.displayName + ' ' + skill.summary).includes(term))).size;
        const candidates = picked ? [picked] : (found.length ? found : await hub.search('', token, namespace, 60))
          .filter(skill => visible(user, skill)).map(skill => ({ skill, score: score(skill) }))
          .sort((a, b) => b.score - a.score).slice(0, 3).map(row => row.skill);
        const actual = await Promise.all(candidates.filter(item => item.namespace === namespace).map(async target => {
          const source = sources.bySkillHubId(String(target.id));
          if (source && !canReadSource(user, source.recordId)) return null;
          const published = await hub.loadPublished(target.namespace, target.slug, token, target.id).catch(error => {
            if (!picked && error instanceof SkillHubError && error.status === 403) return null;
            throw error;
          });
          const item = visible(user, published);
          if (!item) return null;
          const body = item.markdown.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/u, '').trim();
          if (!body) return null;
          return { id: 'skillhub-' + item.id + '-' + item.versionId, name: item.displayName, description: item.summary,
            version: item.version, body, ...(item.sourceRecordId && { recordId: item.sourceRecordId }) };
        }));
        if (picked && !actual.some(Boolean)) fail(404, '当前办理方法已停用或不在你的使用范围内，请重新选用');
        return [...actual.filter(Boolean), ...available];
      } catch (error) {
        if (!picked && (error instanceof SkillHubError || error.status === 409)) return available;
        return fromHub(() => { throw error; });
      }
    },
  };
}
