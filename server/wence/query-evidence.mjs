import { catalog, isA } from '../ontology/catalog.mjs';
import { businessPeriod, groupedPaths, queryEvidence, resourcePaths } from '../assistants/query-evidence.mjs';
import { validCalendarDate } from '../../shared/time/time.mjs';

const sources = {
  find_center_records: '岗位可见的业务档案', read_center_record: '业务记录和关联档案',
  read_center_staffing: '人员任职、出勤日历、工作安排、请假和日报', read_center_finance: '收入、成本、分摊和预算记录',
  read_individual_compensation: '本岗位获准查询的薪酬记录', read_customer_evidence: '客户、合同、反馈和需求记录',
  read_equipment_window: '设备预约和校准记录', search_center_knowledge: '岗位可查的知识档案和已发布文档',
  read_application_followup: '申报档案、提交回执和待答复通知', read_test_request_progress: '提测单、关联用例和已登记的执行结果',
  read_managed_project_cost: '负责项目的预算和已确认成本',
};
const staffingErrors = new Map([
  ['请明确是否沿用上轮人员统计区间', '还需说明是否沿用上次的日期。'],
  ['没有可沿用的人员统计区间，请指定起止日期', '此前没有留存可沿用的日期。'],
  ['沿用上轮人员统计区间时无需另填起止日期', '同时指定了新日期和沿用旧日期，还需确认采用哪组日期。'],
  ['结束日期早于开始日期', '结束日期早于开始日期。'],
  ['请先找到研发中心内的有效组织', '当前范围内没有找到指定部门。'],
  ['测算追加支援请指定人员和大于零的新增人时。', '尚未明确支援人员或有效的新增人时。'],
]);
const normalized = value => typeof value === 'string' ? value.trim().normalize('NFKC').toLowerCase() : '';

export function wenceQueryEvidence(tool, args, data, visible, depend, organizationId) {
  const { name, relationPath, link } = queryEvidence(visible, depend);
  const source = sources[tool];
  const detail = (action, result, path) => ({ source, action, result, ...(path && { path }) });
  if (!data) return detail('按本轮条件查询业务资料。', '本次查询未完成。');
  if (data.error || data.found === false) {
    const reason = staffingErrors.get(data?.error) || ({
      read_individual_compensation: '未能在本轮明确指定并获准的范围内核对。',
      read_managed_project_cost: '未找到本岗位可核对的项目预算或成本。',
      read_center_record: data?.message ? '有多条同名记录，还需确认具体记录。' : '没有找到可查看的记录。',
    })[tool] || '当前范围或查询条件下没有取得可核对的结果。';
    return detail('核对查询所需的范围、对象和条件。', reason);
  }
  if (tool === 'find_center_records') {
    const type = Object.entries(catalog.classes).find(([key, item]) => [normalized(key), normalized(item.name)].includes(normalized(args.type)))?.[1].name;
    const project = args.project && data.records.flatMap(({ id }) => {
      const row = visible.get(id);
      return [row?.data.taskInProject ?? row?.data.milestoneOf].flat();
    }).find(id => typeof id === 'string' && (id === args.project || normalized(visible.get(id)?.data.nameZh) === normalized(args.project)));
    const paths = [];
    for (const item of data.records) {
      const row = visible.get(item.id);
      if (project && [row?.data.taskInProject ?? row?.data.milestoneOf].flat().includes(project)) paths.push(link(item.id, '查到所属项目', project));
      for (const [labels, ids, verb] of [[item.assignees, row?.data.workAssignee ?? row?.data.ownedBy, '查到承办人'],
        [item.departments, row?.data.belongsToOrg, '查到所属部门']]) {
        if (labels) for (const id of [ids].flat()) if (labels.includes(visible.get(id)?.data.nameZh)) paths.push(link(item.id, verb, id));
      }
    }
    const criteria = [type, project && name(project), validCalendarDate(args.dueOn) && ('到期日 ' + args.dueOn),
      ['本人负责', '本部协作'].includes(args.projectDuty) && args.projectDuty, args.query && '本轮关键词'].filter(Boolean);
    const first = data.records[0] && name(data.records[0].id);
    if (data.message) return detail('按项目名称查找相关记录。', '有多个同名项目，还需确认具体项目。');
    return detail(criteria.length ? '按' + criteria.join('、') + '筛选。' : '在当前岗位可见范围内查找。',
      data.records.length ? '本页找到 ' + data.records.length + ' 条' + (first ? '，包括' + first : '') + '。'
        : '本页没有符合条件的记录。', groupedPaths(paths));
  }
  if (tool === 'read_center_record') {
    const path = relationPath(data.id, data.related);
    return detail('打开' + (name(data.id) || '选定记录') + '，沿业务资料中登记的关系向前、向后查找。',
      '本页查到 ' + data.related.length + ' 条关联记录。', path);
  }
  if (tool === 'read_center_staffing') {
    const org = args.organizationId ? [...visible.values()].find(row => ['OrganizationalUnit', 'Team'].includes(row.type)
      && (row.id === args.organizationId || row.data.nameZh === args.organizationId))?.id : organizationId;
    const person = args.personId && [...data.staff, ...data.unverified, ...data.outsideEffectiveDates].find(row => row.id === args.personId);
    const department = name(org), personName = person && name(person.id);
    const team = person?.teams?.filter(row => row.id !== org).map(row => name(row.id)).filter(Boolean).slice(0, 2).join('、');
    const action = '核对 ' + data.snapshot + ' 的有效任职，按 ' + businessPeriod(data.from, data.through) + (department ? ' 在' + department : '') + '核对'
      + (personName ? personName + '的排期' : '人员排期') + (team ? '（任职部门为' + team + '）' : '')
      + '，合并排期和已批准请假中重叠的时段，另行统计日报填报的人时。';
    const one = args.personId && data.staffing.find(row => row.id === args.personId);
    let measured;
    if (one) {
      measured = [one.bookedHours == null ? '已有排期工时待核实' : '已有排期占用 ' + one.bookedHours + ' 人时',
        one.availableHours == null ? '没有完整的应出勤工时' : '应出勤 ' + one.availableHours + ' 人时',
        one.actualReportedHours == null ? (one.actualLogCount ? '已填报的人时仍需核实' : '没有已提交的工时记录') : '已填报 ' + one.actualReportedHours + ' 人时',
        one.candidateGapHours == null ? '空档暂不能确认' : '扣除占用后，可进一步核实的空档为 ' + one.candidateGapHours + ' 人时'].join('，');
    } else if (args.personId) {
      measured = !person ? '当前范围内没有找到这位人员的排期资料'
        : data.unverified.some(row => row.id === person.id) ? '这位人员的任职待核实，暂不能核算可用工时' : '所查任职日期内没有生效任职，暂不能核算可用工时';
    } else {
      const comparable = data.staffing.filter(row => row.bookedHours !== null && row.availableHours !== null);
      measured = '查到 ' + data.staffing.length + ' 名已确认任职的人员，另有 ' + data.unverifiedPeople + ' 人的任职待核实'
        + (data.availableHours == null ? '，应出勤工时还不完整' : '，应出勤合计 ' + data.availableHours + ' 人时')
        + (comparable.length ? '。其中 ' + comparable.length + ' 人可以对照出勤和排期，他们已登记的占用合计 '
          + Number(comparable.reduce((total, row) => total + row.bookedHours, 0).toFixed(2)) + ' 人时' : '');
    }
    if (data.supportImpact) {
      const { supportHours, candidateGapHours, shortfallHours } = data.supportImpact;
      measured += '。新增支援 ' + supportHours + ' 人时' + (shortfallHours === null
        ? '，候选空档待核实，暂不能测算缺口'
        : '，若可用满 ' + candidateGapHours + ' 人时的候选空档，最低缺口 ' + shortfallHours + ' 人时');
      if (data.supportOptions) {
        const { fixedHours, prioritizeSupport, keepOriginal } = data.supportOptions;
        const plan = row => '原任务 ' + row.originalHours + ' 人时，支援 ' + row.supportHours + ' 人时'
          + (row.deferOriginal ? '，原任务顺延 ' + row.deferOriginal + ' 人时' : '')
          + (row.deferSupport ? '，支援顺延 ' + row.deferSupport + ' 人时' : '');
        if (fixedHours) measured += '。另有 ' + fixedHours + ' 人时的占用保持不变';
        measured += '。优先支援时，' + plan(prioritizeSupport) + '。保留原排期时，' + plan(keepOriginal);
      }
    }
    const paths = data.staff.flatMap(row => row.teams.map(team => link(row.id, '经有效任职查到部门', team.id)));
    for (const row of data.staffing) for (const calendar of row.calendarSources) paths.push(link(row.id, '查到应出勤记录', calendar));
    const kinds = { WorkLog: '日报', WorkAllocation: '工作安排', LeaveRequest: '请假记录', SupportActivity: '支持事项', TrainingActivity: '培训' };
    for (const item of data.workload) {
      if (!item.id || !visible.has(item.id)) continue;
      for (const workId of item.work) {
        const work = name(workId);
        if (!work) continue;
        const projectIds = item.projects.filter(id => id === workId || [visible.get(workId)?.data.taskInProject].flat().includes(id));
        if (!projectIds.length) paths.push(link(item.id, '查到关联工作', workId));
        for (const projectId of projectIds) {
          const project = name(projectId);
          if (!project) continue;
          const direct = workId === projectId;
          paths.push({ kind: item.type + direct, id: [item.id, workId, projectId].join('/'),
            text: '从' + kinds[item.type] + (direct ? '查到所属项目' + project : '查到工作' + work + '，再查到所属项目' + project) });
        }
      }
    }
    return detail(action, measured + '。', groupedPaths(paths));
  }
  if (tool === 'read_center_finance' || tool === 'read_managed_project_cost') {
    const project = tool === 'read_managed_project_cost' ? name(data.id) : args.projectId && data.references.includes(args.projectId) && name(args.projectId);
    const amounts = data.totals.flatMap(row => {
      const currency = ({ CNY: '人民币元', RMB: '人民币元', USD: '美元', EUR: '欧元' })[row.currency];
      if (!currency) return [];
      const fields = tool === 'read_center_finance' ? [['已确认收入', row.income], ['实际成本', row.actualCosts], ['账面结余', row.recordedCenterBalance]]
        : [['预算', row.budget], ['成本', row.costs], ['成本与预算的差额', row.difference]];
      return fields.filter(([, value]) => typeof value === 'string' && /^-?\d+\.\d{2}$/u.test(value)).map(([label, value]) => label + ' ' + value + ' ' + currency);
    });
    const paths = [];
    const used = new Set(data.references);
    for (const id of used) {
      const row = visible.get(id);
      if (!row) continue;
      for (const owner of [row.data.amountFor].flat()) if (used.has(owner) && isA(visible.get(owner)?.type ?? '', 'Project')) paths.push(link(id, '查到款项归属的项目', owner));
      for (const cost of [row.data.allocatedFromCost].flat()) if (used.has(cost)) paths.push(link(id, '追溯到原始成本', cost));
    }
    return detail('按 ' + businessPeriod(data.from, data.through) + (project ? ' 核对' + project : ' 核对期间记录') + '，分币种汇总，已计入项目的直接成本不重复分摊。',
      '得到 ' + data.totals.length + ' 组币种汇总' + (amounts.length ? '，' + amounts.join('、') : '') + '，另有 '
        + (data.unconfirmed || data.pending).length + ' 条记录待核实。', groupedPaths(paths));
  }
  if (tool === 'read_individual_compensation')
    return detail('只核对本轮明确指定人员的授权记录。', data.results.length ? '查到可核对的记录，个人金额只在获准的答复中展示。' : '没有查到可核对的记录。');
  if (tool === 'read_customer_evidence') {
    const contracts = new Set(data.customers.flatMap(row => row.contracts.map(item => item.id)));
    const paths = data.customers.flatMap(row => [...row.contracts.map(item => link(row.id, '查到关联合同', item.id)),
      ...row.feedback.map(item => link(row.id, visible.get(item.id)?.type === 'Feedback' ? '查到客户反馈' : '查到相关需求', item.id))]);
    return detail(args.signedOnly === true ? '只保留有签约依据的客户。' : '逐个客户核对关联合同及其签约状态。',
      '找到 ' + data.customers.length + ' 个客户，关联 ' + contracts.size + ' 份不同合同。', groupedPaths(paths));
  }
  if (tool === 'read_equipment_window') {
    const target = name(data.resource.id);
    return detail('按 ' + businessPeriod(data.window.start, data.window.end) + ' 比对' + (target || '所选设备') + '的预约和校准时段。',
      '查到可见预约 ' + data.bookings.length + ' 项、校准记录 ' + data.calibrations.length + ' 条'
      + (data.sharedOccupiedWindows?.length ? '，还有共享占用时段' : '') + (data.resourceUnavailable ? '，设备当前不可用' : '')
      + (data.calibrationConflict ? '，现有校准记录未覆盖所查时段' : '') + '。', resourcePaths(data, data.bookings, data.calibrations, link));
  }
  if (tool === 'search_center_knowledge') {
    const hits = data.filter(hit => hit?.id && visible.has(hit.id));
    const example = hits.length && name(hits[0].id);
    return detail('按本轮问题查找岗位可见的知识段落。', '查到 ' + hits.length + ' 处原文' + (example ? '，包括' + example : '') + '。');
  }
  if (tool === 'read_application_followup') {
    const saved = data.cases.filter(row => row.receipt);
    const paths = data.cases.flatMap(row => [row.receipt && link(row.id, '查到提交回执', row.receipt.id),
      ...row.pendingRounds.flatMap(round => [link(row.id, '查到待答复轮次', round.id), round.notice && link(round.id, '查到待答复通知', round.notice.id)])]);
    return detail('从在办申报核对提交回执和待答复轮次。', '核对 ' + data.cases.length + ' 件申报，其中 ' + saved.length + ' 件有回执，'
      + '待答复共 ' + data.cases.reduce((total, row) => total + row.pendingRounds.length, 0) + ' 轮。', groupedPaths(paths));
  }
  if (tool === 'read_test_request_progress') {
    const request = name(data.id);
    const paths = data.cases.flatMap(row => [link(data.id, '查到关联用例', row.id), row.result && link(row.id, '查到已登记的执行结果', row.result.id)]);
    return detail('从' + (request || '提测单') + '查关联用例，按已登记的结果分类。',
      '通过 ' + data.counts.Pass + ' 项，失败 ' + data.counts.Fail + ' 项，阻塞 ' + data.counts.Blocked + ' 项，待执行 ' + data.counts.pending + ' 项。',
      groupedPaths(paths));
  }
}
