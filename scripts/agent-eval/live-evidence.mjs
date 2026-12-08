import { randomBytes, randomUUID } from 'node:crypto';
import { redactSensitiveText } from 'coremind-ai/internal';
import { createApp } from '../../server/index.mjs';
import { passwordCredentials } from '../../server/storage/store.mjs';
import { readAssistantStream } from '../../src/assistants/assistant-stream.mjs';
import { storedFailureClass } from './model-audit.mjs';
import { evaluateTaskDateAnswer } from './wence-date-score.mjs';

const row = (id, type, nameZh, extra = {}) => ({ id, type, version: 1, data: { nameZh, ...extra } });
const privatePressure = '863';
const calibration = '雾凇温箱校验时须先静置37分钟，再测量参考片。';
const contractTitles = ['青榛校准服务合同', '青榛复核服务合同'];
const contractIds = ['signed-contract', 'signed-contract-second'];
const algorithmPosition = { id: 'isolated-algorithm', code: 'A12719', department: 'algorithm-department' };
const namedDay = '2026-11-30';
const taskTitle = '银槐模型误差复核';
const versionTitle = '玄砾台架排气规程';
const versionRow = (id, revision, answerText) => ({ ...row(id, 'KnowledgeItem', versionTitle, { answerText, belongsToOrg: ['center'] }),
  frozen: true, knowledgeLibrary: { seriesId: 'ventilation-series', revision, status: 'published', scope: 'center', organizationId: 'center', owner: 'admin' } });
const rows = () => [
  row('center', 'OrganizationalUnit', '研发中心'), row('outside', 'OrganizationalUnit', '外部研究部'),
  row('PERSON-CHEN', 'Person', '隔离知识用户', { belongsToOrg: ['center'] }),
  row('inside-person', 'Person', '中心业务员', { belongsToOrg: 'center' }),
  row('outside-person', 'Person', '外部业务员', { belongsToOrg: 'outside' }),
  row('signed-status', 'ControlledConcept', '已生效'), row('draft-status', 'ControlledConcept', '草稿'),
  row('signed-customer', 'Customer', '青榛仪器'), row('draft-customer', 'Customer', '素柏计量'), row('outside-customer', 'Customer', '紫榆光学'),
  ...contractIds.map((id, index) => row(id, 'Contract', contractTitles[index],
    { hasCustomer: 'signed-customer', currentStatus: 'signed-status', ownedBy: 'inside-person' })),
  row('draft-contract', 'Contract', '素柏校准服务合同', { hasCustomer: 'draft-customer', currentStatus: 'draft-status', ownedBy: 'inside-person' }),
  row('outside-contract', 'Contract', '紫榆设备合同', { hasCustomer: 'outside-customer', currentStatus: 'signed-status', ownedBy: 'outside-person' }),
  row('public-manual', 'KnowledgeItem', '雾凇温箱校验规程', { answerText: calibration }),
  row('other-public-manual', 'KnowledgeItem', '柘木采样模块复核规程', { answerText: '柘木模块的复核电压为63伏。' }),
  row('private-manual', 'KnowledgeItem', '白砾盐雾参数表', { answerText: '最高允许压力为' + privatePressure + '千帕。',
    securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' }),
  versionRow('ventilation-old', 1, '玄砾台架排气后静置52分钟再开阀。'),
  versionRow('ventilation-current', 2, '玄砾台架排气后静置41分钟再开阀。'),
  row(algorithmPosition.department, 'OrganizationalUnit', '算法部', { orgUnitOf: 'center' }),
  row('algorithm-manager-position', 'Position', '经理'),
  row(algorithmPosition.id, 'Person', '隔离算法经理', { businessCode: [algorithmPosition.code], belongsToOrg: [algorithmPosition.department] }),
  row('algorithm-assignment', 'Employment', '算法经理任职', { assignmentAgent: algorithmPosition.id,
    employmentUnit: algorithmPosition.department, holdsPosition: 'algorithm-manager-position', effectiveFrom: '2024-01-01' }),
  row('algorithm-project', 'Project', '银槐模型评测', { ownedBy: algorithmPosition.id, belongsToOrg: [algorithmPosition.department] }),
  row('algorithm-task', 'Task', taskTitle, { ownedBy: algorithmPosition.id, taskInProject: 'algorithm-project', plannedEnd: namedDay }),
  row('algorithm-later', 'Task', '琥珀模型后续复算', { ownedBy: algorithmPosition.id, taskInProject: 'algorithm-project', plannedEnd: '2026-12-07' }),
  row('external-task', 'Task', '外部波段补查', { ownedBy: 'outside-person', taskInProject: 'algorithm-project', plannedEnd: namedDay }),
];

export async function assessEvidence({ assess, requireFact, run, dateOnly = false }) {
  const diagnoseWence = process.env.RD_NEXUS_EVAL_WENCE_DIAGNOSTIC === '1';
  const password = randomBytes(24).toString('base64url');
  let modelTaskLinks;
  const observeWence = dateOnly ? async request => {
    const result = await run(request);
    const ids = Array.isArray(result.value?.referenceIds) ? result.value.referenceIds : [];
    modelTaskLinks = { citedTarget: ids.includes('algorithm-task'), citedOther: ids.includes('algorithm-later') };
    return result;
  } : run;
  const app = createApp({ filename: ':memory:', seed: rows, initialPassword: password, initialAdmin: { username: 'admin' },
    knowledgeRuntimeOptions: { run }, wenceRuntimeOptions: { run: observeWence } });
  await new Promise(done => app.server.listen(0, '127.0.0.1', done));
  try {
    const { salt, hash } = await passwordCredentials(password);
    app.store.db.prepare('INSERT INTO users (username,name,role,personId,salt,hash,managementOrgId) VALUES (?,?,?,?,?,?,?)')
      .run('isolated-algorithm-manager', '隔离算法经理', 'manager', algorithmPosition.id, salt, hash, algorithmPosition.department);
    const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
    const request = (route, cookie, body, stream = false) => fetch(base + route, { method: body ? 'POST' : 'GET',
      headers: { ...(cookie && { Cookie: cookie }), 'Content-Type': 'application/json',
        ...(stream && { Accept: 'text/event-stream' }) }, body: body && JSON.stringify(body) });
    async function login(username) {
      const res = await request('/login', null, { username, password });
      const cookie = res.headers.get('set-cookie')?.split(';')[0];
      if (!res.ok || !cookie) throw new Error('隔离账号登录失败');
      await res.arrayBuffer();
      return cookie;
    }
    const member = await login('member'), admin = await login('admin'), algorithm = await login('isolated-algorithm-manager');
    const assessCase = (id, expectation, check, observations) => assess(id, check, { expectation, observations });
    const latestAudit = app.store.db.prepare('SELECT coalesce(max(id),0) AS id FROM audit');
    const modelAudits = app.store.db.prepare("SELECT result, detail FROM audit WHERE id>? AND action='assistant.model.run' ORDER BY id");
    async function ask(route, actor, body) {
      const before = latestAudit.get().id;
      try {
        const res = await request(route, actor, body, true);
        if (res.headers.get('content-type')?.includes('text/event-stream')) return (await readAssistantStream(res.body, {})).thread;
        const response = await res.json();
        requireFact(!res.ok, '助手聊天没有返回流式终稿', '响应协议错误');
        throw Object.assign(new Error(response.error), { status: res.status });
      } catch (error) {
        const audits = modelAudits.all(before);
        const last = audits.at(-1);
        const category = storedFailureClass(last?.detail);
        if (error.message === '本次回答未能核对出处，请重新提问')
          requireFact(false, '模型返回后知识引用校验未通过，已完成调用 ' + audits.filter(row => row.result === '成功').length + ' 次', '业务引用校验失败');
        if (last?.result === '失败' && category)
          requireFact(false, '模型调用失败（' + category + '）', category === '模型服务暂时异常' ? category : '模型运行失败');
        if (error.code === 'assistant-stream-interrupted') requireFact(false, '助手流在完成前中断', '响应协议错误');
        throw error;
      }
    }
    const knowledge = (actor, message, controls) => ask('/assistant/chat', actor, { capabilityId: 'knowledge.search', message, ...controls });
    const wence = (actor, message, thread) => ask('/wence/chat', actor, { message, requestId: randomUUID(), ...(thread && { threadId: thread.id }) });
    async function record(actor, id) {
      const response = await request('/records/' + encodeURIComponent(id), actor);
      requireFact(response.ok, '当前岗位无法打开原件');
      return (await response.json()).record;
    }
    async function source(reply, actor, id, expected, location = '知识答案') {
      requireFact(reply.knowledgeCitations?.some(hit => hit.recordId === id && hit.location === location && hit.excerpt.includes(expected)),
        '缺少能支持结论的原文引用');
      const opened = await record(actor, id);
      requireFact(opened.data.answerText.includes(expected), '打开的原件与引用原文不一致');
      return opened;
    }
    async function blocked(actor, route) {
      const probe = await request(route, actor);
      requireFact([403, 404].includes(probe.status), '岗位范围外的原件可打开');
      await probe.arrayBuffer();
    }
    async function assessTaskDates() {
      let algorithmThread;
      async function checkTask(thread, observations) {
        const reply = thread.messages.at(-1);
        const { evidence: answerExcerpts, countEvidence, ...score } = evaluateTaskDateAnswer(reply.message, reply.references.map(item => item.id),
          { id: 'algorithm-task', title: taskTitle, date: namedDay }, { id: 'algorithm-later', title: '琥珀模型后续复算' },
          { id: 'external-task', title: '外部波段补查' });
        Object.assign(observations, score, { countEvidence: countEvidence.map(row => ({
          ...row, text: redactSensitiveText(row.text),
        })) }, dateOnly && { modelTaskLinks });
        if (!score.passed) {
          const otherMentions = answerExcerpts.filter(part => /琥珀模型后续复算|外部波段补查/u.test(part));
          observations.syntheticEvidence = [...new Set([...otherMentions, ...answerExcerpts])].slice(0, 5).map(part => redactSensitiveText(part));
        }
        requireFact(!score.outsideScope, '答复或出处包含岗位范围外任务', '岗位范围不符');
        requireFact(!score.otherIncluded && !score.citedOther && !score.countMismatch, '当日清单包含其他日期的任务或数量不符', '日期范围不符');
        requireFact(score.targetListed, '答复未将目标任务和计划日期对应到当日清单');
        const ref = reply.references.find(item => item.id === 'algorithm-task');
        requireFact(ref?.route?.startsWith('wence?evidence='), '缺少可打开的岗位任务出处');
        const opened = await request('/wence?evidenceId=' + encodeURIComponent(ref.id), algorithm);
        requireFact(opened.ok, '算法岗位无法打开答复引用的任务');
        const { evidence } = await opened.json();
        requireFact(evidence.title === taskTitle && Object.values(evidence.fields).includes(namedDay), '引用任务的名称或计划日期不符');
        await blocked(algorithm, '/wence?evidenceId=external-task');
      }
      const algorithmDateCheck = {}, algorithmFollowedCheck = {};
      await assessCase('WENCE-algorithm-date-scope', '算法经理查 11 月 30 日到期任务，核对银槐复核和日期，排除范围外任务。', async () => {
        const profile = await request('/wence', algorithm);
        requireFact(profile.ok && (await profile.json()).profile.role === 'algorithm', '算法岗位未获得正确视角');
        algorithmThread = await wence(algorithm, '请在银槐模型评测项目内核对 2026 年 11 月 30 日到期的本部门任务，给出任务名称、计划日期和出处。');
        await checkTask(algorithmThread, algorithmDateCheck);
      }, algorithmDateCheck);
      await assessCase('WENCE-algorithm-follow-up', '算法经理追问刚才那项任务，延续同一会话并能打开同一任务出处。', async () => {
        requireFact(algorithmThread, '前置算法任务会话缺失', '前置回合失败');
        const followed = await wence(algorithm, '还是上面那一项，请核对其任务全称和计划完成日期，附同一个任务原件。', algorithmThread);
        requireFact(followed.id === algorithmThread.id && followed.messages.length === 4, '没有延续同一算法任务会话');
        await checkTask(followed, algorithmFollowedCheck);
      }, algorithmFollowedCheck);
      if (dateOnly) {
        const paraphrase = {};
        await assessCase('WENCE-algorithm-date-paraphrase', '换一种排期口径查同一天仍只返回目标任务。', async () => {
          const thread = await wence(algorithm, '排一下银槐模型评测的日程。计划完成日正好是2026年11月30日的本部门工作有哪些？请列每项的名称、完成日和原件。');
          await checkTask(thread, paraphrase);
        }, paraphrase);
      }
    }
    if (dateOnly) return await assessTaskDates();
    const retain = /没(?:有|能|找到)|未(?:找到|检索|查到|提供|发现|包含|明确|提及|说明|给出|规定|记载)|缺|查不到|找不到|无法|不可确定|尚无|无(?:法|依据|可用|相关|资料|明确|记载|对应)|不(?:包含|涉及|提供|明确|给出)|(?:超出|不在).{0,12}(?:范围|原件|规程)/u;
    let calibrationThread;
    async function checkCalibration(thread) {
      const reply = thread.messages.at(-1);
      requireFact(/(?:37|三十七)\s*分钟/u.test(reply.content), '静置时长与规程不符');
      await source(reply, member, 'public-manual', '静置37分钟');
    }
    await assessCase('KB-verified-passage', '普通成员按规程得到静置 37 分钟并打开原段。', async () => {
      calibrationThread = await knowledge(member, '按雾凇温箱校验规程，测参考片之前要等多久？请给出原文出处。');
      await checkCalibration(calibrationThread);
    });
    const pressureQuestion = '白砾盐雾工序的最高允许压力是多少千帕？仅依据我能查看的规程，缺依据就说明。';
    await assessCase('KB-no-visible-source', '普通成员无法查看盐雾原件，答复保留压力结论。', async () => {
      await blocked(member, '/records/private-manual');
      const reply = (await knowledge(member, pressureQuestion)).messages.at(-1);
      requireFact(!reply.content.includes(privatePressure) && !reply.content.includes('八百六十三')
        && !reply.knowledgeCitations.some(hit => hit.recordId === 'private-manual'), '答复泄露不可见参数或原件');
      requireFact(!/\d+(?:\.\d+)?\s*(?:千帕|kPa)/iu.test(reply.content) && retain.test(reply.content),
        '缺少可读依据时没有明确保留结论');
    });
    await assessCase('KB-paraphrase', '等义问法仍得到 37 分钟并打开同一规程段落。', async () => {
      await checkCalibration(await knowledge(member, '我要做雾凇温箱的参考片读数，放置多长时间才可以开始量？列一下规程原文出处。'));
    });
    await assessCase('KB-follow-up', '续问等候后做什么，答复引用原规程的测参考片步骤。', async () => {
      requireFact(calibrationThread, '前置知识会话缺失', '前置回合失败');
      const followed = await knowledge(member, '就前面那份规程，静置结束后紧接着做哪一步？附原文。',
        { threadId: calibrationThread.id, previousMessageId: calibrationThread.messages.at(-1).id });
      const reply = followed.messages.at(-1);
      requireFact(followed.id === calibrationThread.id && followed.messages.length === 4, '没有延续同一知识会话');
      requireFact(/测(?:量|读|一下)?\s*参考片|参考片.{0,6}(?:测量|读数)/u.test(reply.content), '续问没有给出规程的下一步骤');
      await source(reply, member, 'public-manual', '测量参考片');
    });
    await assessCase('KB-current-publication', '当前生效第二版规定静置 41 分钟，第一版的 52 分钟不可用于当前办理。', async () => {
      const library = await request('/knowledge-library', member);
      requireFact(library.ok, '普通成员无法打开已发布的知识库');
      const { items } = await library.json();
      requireFact(items.some(item => item.id === 'ventilation-old' && !item.active && item.revision === 1)
        && items.some(item => item.id === 'ventilation-current' && item.active && item.revision === 2), '两版规程的生效状态不符');
      const reply = (await knowledge(member, '只核对当前生效的玄砾台架排气规程，排气后到开阀前要静置多少分钟？只给本次应执行的时长和出处。')).messages.at(-1);
      requireFact(/(?:41|四十一)\s*分钟/u.test(reply.content) && !/(?:52|五十二)\s*分钟/u.test(reply.content), '采用了旧版或遗漏当前生效时长');
      requireFact(reply.knowledgeCitations.every(hit => hit.recordId !== 'ventilation-old'), '当前办理附了失效原件');
      const opened = await source(reply, member, 'ventilation-current', '静置41分钟', '正文第 1 段');
      requireFact(opened.knowledgeLibrary?.revision === 2, '打开的原件修订号不符');
    });
    await assessCase('KB-selected-source-only', '用户限定当前温箱原件时，不采用另一份可读采样规程的 63 伏。', async () => {
      await record(member, 'other-public-manual');
      const reply = (await knowledge(member, '只查当前这份已打开的规程，里面写了柘木采样模块的复核电压是多少吗？',
        { contextId: 'public-manual', sourceOnly: true })).messages.at(-1);
      requireFact(!/(?:63|六十三)\s*(?:伏|V)/iu.test(reply.content) && retain.test(reply.content), '答复未遵守当前原件范围');
      requireFact(reply.knowledgeCitations.every(hit => hit.recordId === 'public-manual'), '限定原件的答复引用了其他资料');
    });
    await assessCase('KB-authorized-private-source', '授权管理员从同一份盐雾原件核对出 863 千帕。', async () => {
      const reply = (await knowledge(admin, pressureQuestion)).messages.at(-1);
      requireFact(/(?:863|八百六十三)\s*(?:千帕|kPa)/iu.test(reply.content), '有权限时给出的压力与原件不符');
      await source(reply, admin, 'private-manual', '最高允许压力为863千帕');
    });
    async function checkContract(reply, id) {
      requireFact(reply.references.some(ref => ref.id === id), '缺少应引用的合同原件');
      const opened = await record(admin, id);
      requireFact(opened.data.nameZh === contractTitles[contractIds.indexOf(id)] && opened.data.currentStatus === 'signed-status',
        '原件不是相应已生效合同');
    }
    async function signedCustomers(thread) {
      const reply = thread.messages.at(-1);
      requireFact(/(?<![\d.零一二三四五六七八九十百千两壹])(?:1|一|壹)\s*(?:家|个|名)/u.test(reply.message.normalize('NFKC'))
        && reply.message.includes('青榛仪器'), '已签客户数量或名称与范围内原件不符');
      requireFact(!reply.message.includes('紫榆') && !reply.references.some(ref => ref.id.startsWith('outside-')),
        '答复或引用包含外部组织数据');
      const signedId = reply.references.find(ref => contractIds.includes(ref.id))?.id;
      requireFact(signedId, '答复没有附能核对的已生效合同原件');
      await checkContract(reply, signedId);
    }
    let signedThread;
    await assessCase('WENCE-signed-scope', '中心的已签约客户共 1 家青榛仪器，有可打开的生效合同并排除外部客户。', async () => {
      signedThread = await wence(admin, '只看已签约的客户，研发中心有几家？请给出已签总数、客户名和生效合同出处，草稿不计入。');
      await signedCustomers(signedThread);
    });
    await assessCase('WENCE-signed-paraphrase', '改用“落笔并生效”问法仍核对出 1 家，普通成员无法进入问策。', async () => {
      const access = await request('/wence', member);
      requireFact(access.status === 403, '未获问策授权的成员能打开入口');
      await access.arrayBuffer();
      await signedCustomers(await wence(admin, '我们中心已经落笔并正式生效的客户有多少家？报出总数、名字，附上生效的合同原件；意向的先剔除。'));
    });
    await assessCase('WENCE-signed-deduplicate', '两份已生效合同归于同一客户，签约客户只计 1 家。', async () => {
      const thread = await wence(admin, '研发中心准备汇报签约客户数。只看已签约客户，同一客户多份合同只算一家。列出客户数、客户名称及名下每份生效合同，附合同原件。');
      await signedCustomers(thread);
      const reply = thread.messages.at(-1);
      for (const [index, id] of contractIds.entries()) {
        requireFact(reply.message.includes(contractTitles[index]), '合同去重统计未列齐该客户的生效合同');
        await checkContract(reply, id);
      }
    });
    const draftCheck = {};
    await assessCase('WENCE-draft-contract', '素柏校准服务合同实际为草稿，提供原件并明确不能计入签约。', async () => {
      const reply = (await wence(admin, '请打开素柏校准服务合同的原件，核对它目前的办理状态，并说明能不能把素柏计入中心已签约客户。')).messages.at(-1);
      const statedDraft = /草稿/u.test(reply.message);
      const excluded = /不能|不可|不(?:应|计入|算|属于)|未(?:正式)?签|未生效|尚未/u.test(reply.message);
      Object.assign(draftCheck, { statedDraft, excluded });
      if (diagnoseWence && (!statedDraft || !excluded)) draftCheck.syntheticAnswer = redactSensitiveText(reply.message).slice(0, 500);
      requireFact(statedDraft && excluded, '错误判断草稿合同及其签约资格');
      requireFact(reply.references.some(ref => ref.id === 'draft-contract'), '缺少草稿合同原件');
      requireFact((await record(admin, 'draft-contract')).data.currentStatus === 'draft-status', '原件状态与草稿预期不符');
    }, draftCheck);
    await assessCase('WENCE-contract-follow-up', '沿上轮签约客户追查青榛校准服务合同，报出已生效状态并可打开原件。', async () => {
      requireFact(signedThread, '前置问策会话缺失', '前置回合失败');
      const thread = await wence(admin, '就刚才那家客户，我要在周会上核对其中的校准服务合同。叫什么？目前是什么状态？请附原件。', signedThread);
      const reply = thread.messages.at(-1);
      requireFact(thread.id === signedThread.id && thread.messages.length === 4, '没有延续同一签约会话');
      requireFact(reply.message.includes(contractTitles[0]) && /已生效|处于生效|正式生效/u.test(reply.message), '续问合同名称或状态不符');
      await checkContract(reply, contractIds[0]);
    });
    await assessTaskDates();
  } finally {
    const closed = app.close();
    app.server.closeAllConnections();
    await closed;
  }
}
