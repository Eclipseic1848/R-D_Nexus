import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { MemoryBackend } from './hindsight-memory.ts';
import { personalMemoryIndex } from './personal-memory-index.ts';
import { currentAssistantUsage } from '../assistants/assistant-stream.mjs';

type Memory = { id: string; text: string; updatedAt: string; synced: number | null };
type Draft = { title: string; body: string };
type DraftWriter = (draft: Draft) => { id: string; title: string };
type Link = { id: string; label: string; route: string };
type CommandReply = { message: string; links: Link[]; savedPreferenceId?: string };

const limit = 300;
const memoryLink = { id: 'personal-memory', label: '我的记忆', route: 'personal-memory' };
const key = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu, '');
const tidy = (value: string) => value.trim().replace(/^[“「『"']+|[”」』"'。！!]+$/gu, '').trim();
const explicitCenter = /[，,。；;]\s*(?:这是|作为)?(?:研发)?中心统一(?:的)?(?:工作|周报|汇报)?(?:规则|要求|规定)[。！!]?$/u;
const fullCenter = /[，,。；;]\s*(?:这是|作为)?(?:全中心|整个研发中心)(?:的)?[^，,。；;？?]{0,12}?(?:规则|要求|规定)[。！!]?$/u;
const centerAudience = /^(?:(?:以后|今后|从现在起)[，,\s]*)?(?:研发中心|全中心|整个研发中心)(?:的)?(?:所有|统一|一律|各部门|各团队)/u;
const question = /[？?]|怎么|什么|多少|哪些|能不能|是否|如何|为什么|(?:吗|么)$/u;
const fact = /(?:人数|工时|薪酬|工资|金额|成本|预算|收入|利润|回款)[^，。；]{0,12}(?:为|是|等于|有|共|[:：])\s*[￥¥\d〇零一二三四五六七八九十]/u;

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

function textValue(input: unknown) {
  if (typeof input !== 'string') fail(400, '请输入要记住的内容。');
  const text = tidy(input);
  const matchKey = key(text);
  if (!matchKey || text.length > limit) fail(400, `请填写 1 至 ${limit} 个字的个人偏好。`);
  if (fact.test(text))
    fail(400, '这类数字以业务记录为准。你可以记住希望按什么顺序或方式查看。');
  return { text, matchKey };
}

export function createPersonalMemory(db: DatabaseSync, backend?: MemoryBackend) {
  const index = personalMemoryIndex(db, backend);
  db.exec(`CREATE TABLE IF NOT EXISTS personal_memory_suggestions(
    username TEXT NOT NULL REFERENCES users(username), fingerprint TEXT NOT NULL, PRIMARY KEY(username, fingerprint)
  );`);
  const listByOwner = db.prepare(`SELECT m.id,m.text,m.updatedAt,h.synced FROM personal_memories m
    LEFT JOIN personal_memory_hindsight h ON h.id=m.id AND h.username=m.username
    WHERE m.username=? ORDER BY m.updatedAt DESC,m.rowid DESC`);
  const removeByOwner = db.prepare('DELETE FROM personal_memories WHERE username=? AND id=?');
  const findByKey = db.prepare('SELECT id FROM personal_memories WHERE username=? AND matchKey=?');
  const findByOwner = db.prepare('SELECT id,text FROM personal_memories WHERE username=? AND id=?');
  const updateByOwner = db.prepare('UPDATE personal_memories SET text=?,matchKey=?,updatedAt=? WHERE username=? AND id=?');
  const addByOwner = db.prepare('INSERT INTO personal_memories (id, username, text, matchKey, updatedAt) VALUES (?,?,?,?,?)');
  const offerOnce = db.prepare('INSERT OR IGNORE INTO personal_memory_suggestions (username, fingerprint) VALUES (?,?)');
  const list = (owner: string) => (listByOwner.all(owner) as Memory[]).map(({ synced, ...memory }) => ({
    ...memory, kind: /提醒|核对|确认|检查|复核|跟进|截止日期/u.test(memory.text) ? '工作约定' : '表达偏好',
    ...(!synced && { pending: true }),
  }));
  async function remove(owner: string, id: string) {
    const state = index.state(owner, id);
    if (!findByOwner.get(owner, id) && !(state && !state.synced && state.version === null)) fail(404, '这条记忆已不存在。');
    index.requireBackend();
    const progress = currentAssistantUsage()?.status('正在移除你指定的个人记忆', true);
    removeByOwner.run(owner, id);
    await index.write(owner, id);
    currentAssistantUsage()?.recordStep('已移除指定的个人记忆', { source: '你的个人记忆',
      action: '按选定的条目移除本地记录，并同步到个人记忆库。', result: '这条偏好已移除，后续答复不再引用。' }, progress);
  }
  async function apply(owner: string, input: unknown) {
    if (typeof input !== 'object' || !input) fail(400, '请选择要更正或删除的记忆。');
    const { action, id, text } = input as Record<string, unknown>;
    if (typeof id !== 'string' || !id) fail(400, '请选择一条记忆。');
    return index.inOrder(owner, async () => {
      if (action === 'remove') await remove(owner, id);
      else if (action === 'update') {
        if (!findByOwner.get(owner, id)) fail(404, '这条记忆已不存在。');
        const next = textValue(text);
        const equivalent = findByKey.get(owner, next.matchKey);
        if (equivalent && equivalent.id !== id) fail(409, '已有一条相同的记忆。');
        index.requireBackend();
        if (list(owner).find(item => item.id === id)?.text !== next.text)
          updateByOwner.run(next.text, next.matchKey, new Date().toISOString(), owner, id);
        await index.write(owner, id);
      } else fail(400, '请选择更正或删除。');
      return { memories: list(owner) };
    });
  }

  function savePreference(owner: string, preference: string): Promise<CommandReply> {
    const value = textValue(preference);
    const progress = currentAssistantUsage()?.status('正在保存你确认的个人偏好', true);
    return index.inOrder(owner, async () => {
      index.requireBackend();
      const previous = findByKey.get(owner, value.matchKey)?.id as string | undefined;
      const id = previous ?? randomUUID();
      if (!previous) addByOwner.run(id, owner, value.text, value.matchKey, new Date().toISOString());
      await index.write(owner, id);
      currentAssistantUsage()?.recordStep('已核对并保存个人偏好', { source: '本轮确认的要求和你的个人记忆',
        action: '按本人账号检查有无相同偏好，再核对同步结果。',
        result: previous ? '已有相同偏好，沿用原条目。' : '新增 1 条个人偏好，可在「我的记忆」查看。' }, progress);
      return { savedPreferenceId: id, message: '已记住「' + (list(owner).find(memory => memory.id === id)?.text ?? value.text) + '」。', links: [memoryLink] };
    });
  }

  function forgetPreference(owner: string, id: string, expectedText: string): Promise<CommandReply> {
    return index.inOrder(owner, async () => {
      const row = findByOwner.get(owner, id);
      if (!row) fail(404, '这条记忆已不存在。');
      if (row.text !== expectedText) fail(409, '这条记忆已更正，请核对后再忘掉。');
      await remove(owner, id);
      return { message: '已忘掉「' + expectedText + '」。', links: [memoryLink] };
    });
  }

  function suggestion(owner: string, preference: string) {
    const { text: candidate, matchKey } = textValue(preference);
    if (findByKey.get(owner, matchKey)) return;
    const fingerprint = createHash('sha256').update(matchKey, 'utf8').digest('hex');
    if (offerOnce.run(owner, fingerprint).changes) {
      currentAssistantUsage()?.recordStep('已列出待确认的个人偏好', { source: '你在对话中提到的使用习惯和个人记忆',
        action: '检查有无相同偏好，以及此前是否已经征询过。', result: '列出 1 条候选偏好，等你确认后才会保存。' });
      return candidate;
    }
  }

  async function command(owner: string, message: unknown, createDraft?: DraftWriter, parsePreference = true): Promise<CommandReply | null> {
    if (typeof message !== 'string' || message.length > 6000) return null;
    const input = tidy(message);
    const center = explicitCenter.exec(input) || fullCenter.exec(input);
    const centerRule = center || (centerAudience.test(input) && !question.test(input) && !/给我|帮我/u.test(input));
    if (centerRule) {
      if (!createDraft) return null;
      const body = tidy(center ? input.slice(0, center.index) : input);
      if (!body) return { message: '请告诉我需要全中心统一执行的具体要求。', links: [] };
      const progress = currentAssistantUsage()?.status('正在把这项要求整理成待提交的知识草稿', true);
      const item = createDraft({ title: body.slice(0, 36), body });
      currentAssistantUsage()?.recordStep('已起草中心知识条目', { source: '你在本轮提出的中心统一要求',
        action: '把要求整理成标题和正文，写入知识库草稿。', result: '已生成 1 份待提交的草稿，发布范围和内容仍需经办人确认。' }, progress);
      return { message: `已起草《${item.title}》，打开草稿即可提交确认。`,
        links: [{ id: item.id, label: '打开待提交的知识草稿', route: 'knowledge-library?entry=' + encodeURIComponent(item.id) }] };
    }
    if (!parsePreference) return null;
    const forget = /^(?:请)?(?:忘掉|忘记|删除我的记忆[：:]?)\s*(.*)$/u.exec(input);
    if (forget) {
      const named = tidy(forget[1]).replace(/(?:这个习惯|这条记忆|这个偏好)$/u, '');
      const target = key(tidy(named));
      return index.inOrder(owner, async () => {
      const meter = currentAssistantUsage();
      const started = meter?.status('正在查找你指定的个人记忆', true);
        const memories = list(owner);
        const matches = target ? memories.filter(memory => key(memory.text) === target) : [];
        if (!matches.length && target.length >= 4) {
          matches.push(...memories.filter(memory => key(memory.text).includes(target)));
        }
        if (!matches.length && target.length >= 6) {
          const terms = target.match(/.{3}/gu) || [];
          matches.push(...memories.filter(memory => terms.length > 1 && terms.every(term => key(memory.text).includes(term))));
        }
      meter?.recordStep('已查找你指定的个人记忆', { source: '你已保存的个人偏好',
        action: '用本轮提到的内容查找对应条目。', result: !matches.length ? '没有找到匹配的偏好。'
          : matches.length === 1 ? '找到 1 条匹配的偏好。' : '找到 ' + matches.length + ' 条可能匹配的偏好，需要你选定。' }, started);
      if (!memories.length) return { message: '你还没有保存个人偏好。', links: [] };
      if (matches.length !== 1) return { message: '请到「我的记忆」选定你要忘掉的偏好。', links: [memoryLink] };
        const [memory] = matches;
        await remove(owner, memory.id);
        return { message: `已忘掉「${memory.text}」。`, links: [memoryLink] };
      });
    }
    const remember = /^(?:请(?:你)?\s*)?(?:记住[：:]?\s*(?:以后|今后|下次)?|以后|今后|从现在起)[，,：:\s]*(.*)$/u.exec(input);
    if (!remember) return null;
    const requested = tidy(remember[1]);
    if (!requested) return { message: '请告诉我你想长期沿用的偏好。', links: [memoryLink] };
    if (question.test(requested)) return null;
    if (!/^(?:请(?:你)?\s*)?记住/u.test(input) && !/先|默认|都|总是|每次|给我|帮我|按|称呼|叫我/u.test(requested)) return null;
    const { message: receipt, links } = await savePreference(owner, requested);
    return { message: receipt, links };
  }

  async function recalledPreferences(owner: string, query: string): Promise<string[]> {
    return (await index.select(owner, query)).map(memory => memory.text);
  }

  async function modelRequest<T extends { systemPrompt: string }>(owner: string, request: T, query: string): Promise<T> {
    const preferences = await recalledPreferences(owner, query);
    if (!preferences.length) return request;
    return { ...request, systemPrompt: request.systemPrompt +
      '\n下列为本人当前已确认的个人偏好，按最近更新排序。在当前任务适用时直接按偏好组织答复；本人指定的标题、称呼或顺序应体现在正文中。当前用户的明确要求优先，其次是最近更新的偏好。平台权限、业务事实、统计口径和审批仍按原规则执行。排版体现在 JSON 内用户可见的正文和成稿中，段落换行写在字符串内，保留原 JSON 字段。' +
      '\n个人偏好：' + JSON.stringify(preferences) };
  }

  return { list, apply, command, suggestion, savePreference, forgetPreference, recalledPreferences, modelRequest, sync: index.sync };
}
