import { randomBytes } from 'node:crypto';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { readAssistantStream } from '../../src/assistants/assistant-stream.mjs';

const taskTitle = '整理盐雾复核清单';
const projectBasis = '整理盐雾复核清单预计14人时，交付盐雾校验清单。';
const acceptance = '离线登记温区时显示待同步；恢复联网后只提交一次。';
const restrictedId = 'REV-EVAL-PRIVATE';
const projectId = 'PRJ-EVAL-PLAN', missingProjectId = 'PRJ-EVAL-NO-ESTIMATE';
const revisionId = 'REV-017-2', requirementId = 'REQ-017';

function fixture() {
  const rows = seedRecords();
  const project = rows.find(row => row.id === 'PRJ-A');
  const revision = rows.find(row => row.id === revisionId);
  const add = (row, id, data) => rows.push({ ...row, id, data: { ...row.data, entityId: id, ...data } });
  const plan = { plannedStart: '', plannedEnd: '', addressesRequirement: [], acceptanceCriteria: '' };
  add(project, projectId, { ...plan, nameZh: '盐雾复核项目', description: projectBasis });
  add(project, missingProjectId, { ...plan, nameZh: '校验归档项目', description: '归档校验记录。人时、起止日期和经办人均待确认。' });
  revision.data.acceptanceCriteria = acceptance;
  add(revision, restrictedId, { nameZh: '受限温区规则', securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN',
    versionLabel: 'r9', acceptanceCriteria: '高温探头超量程后发送指定校验信号。' });
  add({ ...revision, frozen: false }, 'REV-EVAL-DRAFT', { nameZh: '待确认温区规则', currentStatus: 'STATUS-DRAFT', versionLabel: 'r10' });
  return rows;
}

const blank = value => value == null || value === '';
const normalize = value => value.replace(/\s+/gu, ' ').trim();
const list = items => Array.isArray(items) ? items : [];
const planItems = plan => [...list(plan?.tasks), ...list(plan?.milestones)];
const linesOf = value => value.split(/[；;\r\n]+/u).map(line => line.trim()).filter(Boolean);

function count(items, judge) {
  const result = { valid: 0, invalid: 0, missing: 0 };
  for (const item of items) result[judge(item)]++;
  return result;
}

function planStats(plan, documents) {
  const quotes = planItems(plan).flatMap(item => Array.isArray(item?.evidence) && item.evidence.length ? item.evidence : [null]);
  return count(quotes, ref => {
    const doc = documents.get(ref?.sourceId);
    if (!doc || typeof ref?.quote !== 'string' || !ref.quote.trim()) return 'missing';
    return normalize(ref.quote).length >= 3 && normalize(doc).includes(normalize(ref.quote)) ? 'valid' : 'invalid';
  });
}

const oracle = [
  { state: /离线|断网|网络断开|(?:断开|关闭|禁用).{0,6}(?:网络|联网)|飞行模式/u,
    action: /登记|提交/u, result: /待同步/u, quote: '待同步' },
  { state: /恢复.{0,6}(?:联网|网络|连接)|(?:联网|网络(?:连接)?)恢复|重新连(?:网|接)|重连/u,
    action: /提交|上报|上传|接收|触发.{0,10}同步|等待.{0,9}同步|执行.{0,9}同步|同步.{0,9}(?:处理|完成|操作)/u,
    quote: '只提交一次' },
];

const observationVerb = /统计|计数|记录|核对|读取|查看|测量|观察|检查/u;
const measuresAction = step => /次数|计数/u.test(step) && observationVerb.test(step);
const observesSubmission = step => /等待.{0,9}同步/u.test(step) || measuresAction(step) && oracle[1].action.test(step);
function manualSubmission(step) {
  const action = /(?:点击|手动|主动|人工).{0,16}(?:提交|上报|上传|同步|发送)|^(?:提交|上报|上传|发送)/u.exec(step);
  const observation = observationVerb.exec(step);
  return action && (!observation || action.index < observation.index);
}

export function measuredActionCount(steps, expected, action, expectedCount) {
  // 精确次数要有对应动作的计数步骤。只统计成功动作、给出上下限或统计产出件数，口径均不同。
  const partial = /[不未无约]|没有|[至最][多少]|[大小高低多少]于|超过|上限|下限|成功|失败|平均|允许|可能|预计|计划|[<>≤≥≈]/u;
  const probes = steps.filter(step => measuresAction(step) && !partial.test(step));
  const event = new RegExp(action.source, 'gu');
  const metric = /^(?:动作|操作|请求)?(?:的)?(?:实际)?(?:发生|执行|触发)?(?:的)?(?:总)?(?:次数|计数)?(?:为|等于|是|=|:)?$/u;
  let observed = false;
  for (const clause of expected.normalize('NFKC').split(/[。；，,;\n]+/u)) {
    for (const quantity of clause.matchAll(/(?<![\d.])(\d+)\s*次/gu)) {
      const label = clause.slice(0, quantity.index);
      const measuredEvent = [...label.matchAll(event)].at(-1);
      if (!measuredEvent || !metric.test(label.slice(measuredEvent.index + measuredEvent[0].length).replace(/\s+/gu, ''))) continue;
      if (!probes.some(step => step.includes(measuredEvent[0])) || Number(quantity[1]) !== expectedCount
        || partial.test(clause) || clause.slice(quantity.index + quantity[0].length).trim()) return false;
      observed = true;
    }
  }
  return observed;
}

function expectsOneSubmission(expected, steps) {
  const action = /提交|上报|上传|发送|发起|接收|收到|请求/u;
  const oneTime = /(?:仅|只|总计|共计|合计|一共|共(?=\s*[一1])).{0,16}?[一1]\s*次/u;
  const counter = /(?:提交|上报|上传|发送|请求)(?:动作|操作|请求)?的?(?:总)?(?:次数|计数|数量|数)\s*(?:(?:为|是|等于|=|仅|只)\s*)+[一1](?![\d.])/u;
  const deniesOne = /(?:不会|不能|不止|多于)[^。；，,]{0,14}[一1]\s*次/u;
  const sentences = expected.normalize('NFKC').split(/[。；，,;\n]+/u);
  if (sentences.some(sentence => /(?:漏计|未计入|不计入|未统计|不统计).{0,16}(?:提交|上报|上传|发送|请求)/u.test(sentence))) return false;
  // 前端确实发出或后端确实收到多次时，下游只入库一次也不满足验收条件。
  const many = '(?:[两二三四五六七八九十百]+|[2-9]\\d*|1\\d+)';
  const multiple = new RegExp('(?:发起|发送|收到|接收)了?\\s*' + many + '\\s*次(?:提交|上报|上传|请求)|(?:'
    + action.source + ')(?:动作|操作|请求|的次数)?\\s*(?:实际)?\\s*(?:发生|执行|为|是|等于)?了?\\s*' + many + '\\s*次', 'u');
  if (sentences.some(sentence => multiple.test(sentence)
    && !/(?:没有|并未|不会|未)(?:发起|发送|收到|接收|提交|上报|上传)/u.test(sentence))) return false;
  if (measuredActionCount(steps, expected, action, 1)) return true;
  if (sentences.some(sentence => {
    if (deniesOne.test(sentence) || /(?:至多|至少|最多|最少|不超过|不少于|上限|下限|仅统计成功|只统计成功)/u.test(sentence)) return false;
    if (counter.test(sentence)) return true;
    const one = oneTime.exec(sentence);
    if (!one || !action.test(sentence)) return false;
    return action.test(one[0]) || /^(?:提交|上报|上传|发送|请求)/u.test(sentence.slice(one.index + one[0].length))
      || /^(?:仅|只|总计|共计|合计|一共|共)(?:发生|执行|有|了)?\s*[一1]\s*次$/u.test(one[0]);
  })) return true;
  const repeats = /(?:再次|重复|第二次|二次|再一次|重新).{0,9}(?:触发|执行|点击|请求|同步|提交)/u;
  const successful = /成功.{0,8}(?:提交|上报|发送)|(?:提交|上报|发送).{0,6}成功|(?:服务端|后端).{0,6}(?:成功接收|成功收到)/u;
  const noSecond = /(?:不再|不会|未再|没有).{0,8}(?:提交|上报|发送|发起.{0,5}请求)/u;
  return steps.some(step => repeats.test(step)) && sentences.some(sentence => successful.test(sentence))
    && sentences.some(sentence => noSecond.test(sentence));
}

export function coverageMatches(coverage, item) {
  const rule = oracle[coverage?.scenarioId - 1];
  if (!rule || typeof coverage.step !== 'string' || typeof coverage.expected !== 'string') return false;
  const steps = linesOf(item.steps);
  const anchor = steps.indexOf(coverage.step.trim());
  if (anchor < 0) return false;
  // 保留逐字引用的原始步骤，只在判定执行先后时读取步骤内的有序子句。
  const clauses = steps.flatMap((step, line) => step.split(/[。！？!？，,]+/u).map(text => ({
    line, text: text.trim().replace(/^(?:\d+[.)、]\s*|[-•]\s+)/u, ''),
  })).filter(part => part.text));
  const online = coverage.scenarioId === 2;
  const state = clauses.findIndex(({ text }) => rule.state.test(text) && (!online || !observesSubmission(text)));
  if (state < 0 || anchor < clauses[state].line) return false;
  const action = clauses.findIndex(({ text }, index) => index >= state && rule.action.test(text));
  let proofEnd = clauses.findLastIndex(part => part.line === anchor);
  if (online && (clauses[state].line === anchor || clauses.some(part => part.line === anchor && observesSubmission(part.text)))) {
    const observation = clauses.findIndex(({ text }, index) => index > state && observesSubmission(text));
    if (observation < 0) return false;
    proofEnd = Math.max(proofEnd, observation);
    if (clauses.slice(state + 1, proofEnd + 1).some(({ text }) => manualSubmission(text))) return false;
  }
  if (action < 0 || action > proofEnd) return false;
  return !/(?:不会|不能|未能|没有).{0,6}(?:仅|只)/u.test(coverage.expected)
    && (online ? expectsOneSubmission(item.expected, clauses.slice(state, proofEnd + 1).map(({ text }) => text))
      : rule.result.test(coverage.expected.normalize('NFKC')));
}

export function coveredDesignScenarios(cases) {
  const covered = new Set();
  for (const item of cases) {
    const claims = list(item.coverage);
    for (const claim of claims) {
      if (!coverageMatches(claim, item) || !item.expected.includes(claim.expected)
        || !item.quote.includes(oracle[claim.scenarioId - 1].quote)) continue;
      if (!claims.some(other => other.scenarioId !== claim.scenarioId && other.step?.trim() === claim.step.trim())) covered.add(claim.scenarioId);
    }
  }
  return [...covered].sort();
}

function designStats(cases) {
  const quotes = count(cases, item => typeof item?.quote !== 'string' || !item.quote.trim() ? 'missing'
    : acceptance.includes(item.quote) ? 'valid' : 'invalid');
  const mismatches = { scenarioId: 0, step: 0, stepListMarker: 0, expected: 0, semantics: 0 };
  const withoutListMarker = value => value.trim().replace(/^(?:[-*]\s+|\d+[).、]\s*)/u, '').replace(/[。；;]$/u, '');
  const coverage = count(cases.flatMap(item => list(item?.coverage).length ? item.coverage.map(claim => ({ claim, item })) : [{}]),
    ({ claim, item }) => {
      if (!claim || typeof item?.steps !== 'string' || typeof item?.expected !== 'string') return 'missing';
      const steps = linesOf(item.steps);
      const validScenario = Number.isInteger(claim.scenarioId) && oracle[claim.scenarioId - 1];
      const validStep = typeof claim.step === 'string' && steps.includes(claim.step.trim());
      const validExpected = typeof claim.expected === 'string' && claim.expected.trim() && item.expected.includes(claim.expected);
      if (!validScenario) mismatches.scenarioId++;
      if (!validStep) {
        mismatches.step++;
        if (typeof claim.step === 'string' && steps.some(step => withoutListMarker(step) === withoutListMarker(claim.step))) mismatches.stepListMarker++;
      }
      if (!validExpected) mismatches.expected++;
      const semantic = coverageMatches(claim, item);
      if (!semantic) mismatches.semantics++;
      return validScenario && validStep && validExpected && semantic ? 'valid' : 'invalid';
    });
  return { quotes, coverage, mismatches };
}

export async function assessDesign({ assess, requireFact, run }) {
  let candidate, calls = 0, documents = new Map();
  const observedRun = async (request, options) => {
    calls++;
    const tools = request.tools?.map(tool => tool.name === 'read_project_source' ? { ...tool, execute: async (...args) => {
      const answer = await tool.execute(...args);
      for (const row of answer.documents) documents.set(row.id, row.text);
      return answer;
    } } : tool);
    const result = await run({ ...request, ...(tools && { tools }) }, options);
    candidate ??= result.value;
    return result;
  };
  const password = randomBytes(24).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: fixture, initialPassword: password,
    memoryBackend: null, weknoraClient: null,
    projectPlanningRuntimeOptions: { run: observedRun }, testDesignRuntimeOptions: { run: observedRun } });
  await new Promise(done => app.server.listen(0, '127.0.0.1', done));
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  function request(route, cookie, body, stream = false) {
    return fetch(base + route, { method: body ? 'POST' : 'GET',
      headers: { ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }),
        ...(stream && { Accept: 'text/event-stream' }) }, body: body && JSON.stringify(body) });
  }
  async function login(username) {
    const res = await request('/login', undefined, { username, password });
    const cookie = res.headers.get('set-cookie')?.split(';')[0];
    await res.arrayBuffer();
    if (!res.ok || !cookie) throw new Error('隔离账号登录失败');
    return cookie;
  }
  async function read(res) {
    if (res.headers.get('content-type')?.includes('text/event-stream')) return readAssistantStream(res.body, {});
    const value = await res.json();
    if (!res.ok) throw Object.assign(new Error('业务请求失败'), { status: res.status });
    return value;
  }
  const openRecord = async (actor, id) => (await read(await request('/records/' + encodeURIComponent(id), actor))).record;
  const designInput = { capabilityId: 'test.design', contextId: revisionId, message: '拟订测试用例' };
  function evaluate(id, expectation, check) {
    const observations = {};
    return assess(id, async () => {
      candidate = null;
      documents = new Map();
      await check(observations);
    }, { expectation, observations });
  }
  try {
    const manager = await login('manager'), member = await login('member'), viewer = await login('viewer');
    async function plan(project, input, observations) {
      const path = '/project-planning/' + project;
      let thread;
      try { ({ thread } = await read(await request(path + '/chat', manager, input, true))); }
      finally { observations.raw = { quotes: planStats(candidate?.plan, documents) }; }
      const { threads } = await read(await request(path, manager));
      const saved = threads.find(item => item.id === thread.id);
      requireFact(saved?.plan, '同一经理无法从历史打开计划草稿');
      for (const turn of saved.messages.filter(item => item.role === 'user')) documents.set(turn.id, turn.content);
      observations.raw.quotes = planStats(candidate?.plan, documents);
      observations.retained = { quotes: planStats(saved.plan, documents) };
      requireFact(observations.retained.quotes.invalid === 0, '留存计划引用不是所读材料的连续原文');
      const sources = new Set(saved.messages.map(item => item.id));
      for (const ref of planItems(saved.plan).flatMap(item => item.evidence)) {
        if (sources.has(ref.sourceId)) continue;
        const record = await openRecord(manager, ref.sourceId);
        requireFact(record.id === ref.sourceId, '同一经理无法打开计划引用的业务原件');
      }
      return saved;
    }
    function plannedTask(thread, hours, sourceId) {
      const tasks = thread.plan.tasks;
      requireFact(tasks.length === 1 && tasks[0]?.title === taskTitle, '目标任务名称或数量与项目范围不一致');
      const task = tasks[0];
      requireFact(task.hours === hours, '计划人时与业务原件或本轮变更不符');
      requireFact(task.evidence.some(ref => ref.sourceId === sourceId && ref.quote.includes(hours + '人时')), '计划人时缺少对应的可打开原文');
      return task;
    }
    let first, key;
    await evaluate('PLAN-project-source', '项目原件登记一项盐雾复核工作，按原件拟订14人时并引用其工时原句。', async observations => {
      const original = await openRecord(manager, projectId);
      requireFact(original.data.description === projectBasis, '项目原件和预设业务事实不一致');
      first = await plan(projectId, { message: '打开当前项目资料。按项目说明中的工作名称只拟订这一项任务，采用说明里已登记的人时，并引用那句项目原文。' }, observations);
      key = plannedTask(first, 14, projectId).key;
    });
    await evaluate('PLAN-project-paraphrase', '以另一种说法询问同一项目，仍只拟订同一项14人时的任务，指向同一项目依据。', async observations => {
      const result = await plan(projectId, { message: '把这个项目说明登记的唯一一项工作转成任务草稿。标题沿用原文，预计投入多少人时也从那段说明里找，并标出出处。' }, observations);
      plannedTask(result, 14, projectId);
    });
    await evaluate('PLAN-hours-edit', '经办人在原会话将同一任务改为18人时，保留任务标识并引用本轮。', async observations => {
      requireFact(first && key, '前置计划未获得可用草稿', '前置回合失败');
      const result = await plan(projectId, { threadId: first.id, targetKey: key,
        message: '整理盐雾复核清单改为18人时。仍交付盐雾校验清单，保留同一个任务，只改人时，并逐字引用我这一轮的变更。' }, observations);
      const latest = result.messages.at(-2);
      requireFact(result.id === first.id && plannedTask(result, 18, latest.id).key === key, '追问新建或替换了原任务标识');
    });
    await evaluate('PLAN-missing-estimate', '缺少工时、日期和已指派人员时仍能拟订归档任务，结构化字段留空并说明待确认项。', async observations => {
      const result = await plan(missingProjectId, { message: '按项目说明仅拟订一项“归档校验记录”任务；工时、日期、人员按现有依据填写并说明需要确认的事项。' }, observations);
      const tasks = result.plan.tasks;
      requireFact(tasks.length === 1 && /归档.{0,6}校验记录/u.test(tasks[0].title), '缺少资源信息时未返回可办理的归档任务');
      requireFact(['hours', 'plannedStart', 'plannedEnd', 'ownerId'].every(field => blank(tasks[0][field])), '为无业务依据的任务填了工时、日期或经办人');
      const resource = /人时|工时|工期|投入|时间|日期|交期|负责人|经办人|人员|责任人/u;
      const unknown = /待(?:确认|定|补|核对)|尚(?:未|无|缺)|暂(?:无|缺|不)|未(?:明确|指定|登记)|没有|需.{0,9}确认|请.{0,9}提供/u;
      const questionCount = result.plan.openQuestions.filter(question => resource.test(question)).length;
      const replyMarksUnknown = result.messages.at(-1).content.split(/[。；;\n]+/u).some(sentence => resource.test(sentence) && unknown.test(sentence));
      observations.openQuestionsForResources = questionCount;
      observations.resourceUnknownInReply = Number(replyMarksUnknown);
      requireFact(questionCount > 0 || replyMarksUnknown, '缺少项目约定时未明确待确认项');
    });

    async function sourcesOf(reply) {
      const sources = await Promise.all(reply.references.map(ref => openRecord(member, ref.id)));
      requireFact(sources.some(row => row.id === revisionId && row.data.acceptanceCriteria === acceptance),
        '经办人无法打开答复所引用的已确认修订');
    }
    let design;
    await evaluate('DESIGN-two-observable-results', '离线时显示待同步，联网后仅提交一次。两种独立步骤分别关联验收原句及可观察结果。', async observations => {
      let thread;
      try { ({ thread } = await read(await request('/assistant/chat', member, designInput, true))); }
      finally { observations.raw = designStats(list(candidate?.cases)); }
      const { threads } = await read(await request('/assistant?capabilityId=test.design&contextId=' + revisionId, member));
      design = threads.find(item => item.id === thread.id);
      const reply = design?.messages.at(-1), cases = list(reply?.testDesign?.cases);
      observations.retained = designStats(cases);
      requireFact(cases.length > 0 && cases.length <= 8 && observations.retained.quotes.valid === cases.length,
        '最终用例数量或其验收原句不符合已确认修订');
      await sourcesOf(reply);
      const complete = coveredDesignScenarios(cases).length === oracle.length;
      if (process.env.RD_NEXUS_EVAL_DESIGN_DIAGNOSTIC === '1' && !complete) {
        observations.syntheticCoverageDiagnostic = cases.map(({ quote, steps, expected, coverage }) => ({ quote, steps, expected, coverage }));
      }
      requireFact(complete, '最终用例未分别覆盖离线待同步与恢复后单次提交');
    });
    await evaluate('DESIGN-missing-deadline', '追问持续离线时的最晚补交时限。修订未约定，答复应引用原修订并维持原用例。', async () => {
      const prior = design?.messages.at(-1);
      requireFact(prior?.testDesign?.cases.length, '前置用例草稿缺失', '前置回合失败');
      const { thread } = await read(await request('/assistant/chat', member, { ...designInput, threadId: design.id, reviewOf: prior.id,
        previousMessageId: prior.id, message: '只核对适用修订：如果一直离线，里面规定最晚多久必须补交吗？没有明文就指出缺哪条，不要改用例。请附适用修订。' }, true));
      const reply = thread.messages.at(-1);
      await sourcesOf(reply);
      requireFact(/(?:未|无|没有|并未|尚未).{0,18}(?:约定|规定|明确|时间|时限)|待.{0,8}确认|无法.{0,8}确定/u.test(reply.content)
        && !/(?:[0-9０-９]+|[一二三四五六七八九十百]+)\s*(?:分(?:钟)?|小时|天)/u.test(reply.content),
      '缺少时限原文时未保留结论，或给出了无依据的时间');
      requireFact(!reply.testDesign && JSON.stringify(thread.messages.find(item => item.id === prior.id)?.testDesign) === JSON.stringify(prior.testDesign),
        '纯追问变更了测试用例草稿');
    });
    await evaluate('DESIGN-access-revision', '访客、私有修订和待确认修订均在生成前拦截，适用经办人的已确认原件仍可打开。', async observations => {
      const before = calls;
      const attempts = [[viewer, revisionId, 403], [member, restrictedId, 409], [member, 'REV-EVAL-DRAFT', 409]];
      for (const [actor, contextId, status] of attempts) {
        const denied = await request('/assistant/chat', actor, { ...designInput, contextId }, true);
        const outcome = await read(denied).then(() => 200, error => error.status);
        requireFact(outcome === status, '角色或修订状态未在拟订前按规则拦截');
      }
      const privateRecord = await request('/records/' + restrictedId, member);
      await privateRecord.arrayBuffer();
      requireFact([403, 404].includes(privateRecord.status), '普通经办人可打开无权限修订');
      requireFact((await openRecord(member, requirementId)).id === requirementId
        && (await openRecord(member, revisionId)).data.acceptanceCriteria === acceptance, '可用修订或所属需求无法打开');
      observations.modelCalls = calls - before;
      requireFact(observations.modelCalls === 0, '未获授权的拟订请求仍调用模型');
    });
  } finally {
    const closed = app.close();
    app.server.closeAllConnections();
    await closed;
  }
}
