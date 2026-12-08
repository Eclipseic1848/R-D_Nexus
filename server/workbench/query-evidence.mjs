import { catalog } from '../ontology/catalog.mjs';
import { businessPeriod, groupedPaths, queryEvidence, resourcePaths } from '../assistants/query-evidence.mjs';
import { validCalendarDate } from '../../shared/time/time.mjs';

const sources = {
  read_my_inbox: '你的待办和提醒', search_business_records: '当前账号可查看的业务档案',
  read_business_record: '选定的业务记录和相关档案', find_business_entry: '平台菜单和业务办理入口',
  read_my_work_report: '本人日报、已填条目和工作安排', read_person_week: '当周排期、日报和已批准的请假',
  read_staffing_match: '可安排的任务、能力评价、工作安排和请假', read_resource_schedule: '资源档案、预约和校准记录',
};

export function workbenchQueryEvidence(tool, args, data, visible, depend) {
  const { name, relationPath, link } = queryEvidence(visible, depend);
  const detail = (action, result, path) => ({ source: sources[tool], action, result, ...(path && { path }) });
  if (!data || data.error || data.found === false) return detail('核对本次选择的对象和查询条件。', !data ? '本次查询未完成。'
    : ({ read_business_record: '没有找到可查看的业务记录。', read_staffing_match: '任务、日期或投入人时未满足安排条件。',
      read_resource_schedule: '未能按这些条件核对资源预约。', read_my_work_report: '需要有效的工作日期。',
      read_person_week: '未能按当前范围和日期核对人员周报。' })[tool] || '没有取得可核对的资料。');
  if (tool === 'read_my_inbox' || tool === 'search_business_records') {
    const type = tool === 'search_business_records' && Object.entries(catalog.classes).find(([key, item]) => key === args.type || item.name === args.type)?.[1].name;
    const filter = [type, args.mine === true && tool === 'search_business_records' && '本人负责或承办',
      tool === 'read_my_inbox' && ({ today: '当天截止', overdue: '已逾期', recent: '近期提醒' })[args.scope],
      args.query && '本轮关键词'].filter(Boolean);
    const example = data.items[0] && name(data.items[0].id);
    return detail((validCalendarDate(data.today) ? '以 ' + data.today + ' 为准，' : '')
      + (filter.length ? '按' + filter.join('、') + '筛选。' : '查找当前可见的记录。'),
      data.items.length ? '本页找到 ' + data.items.length + ' 项' + (example ? '，包括' + example : '') + '。' : '本页没有符合条件的事项。');
  }
  if (tool === 'read_business_record') {
    const related = data.related.map(row => ({ id: row.record.id, relations: [row.relation] }));
    return detail('打开' + (name(data.record.id) || '选定的业务记录') + '，核对业务字段和已登记的前后关联。',
      '查到 ' + Object.keys(data.fields).length + ' 项有值的业务字段和 ' + related.length + ' 项关联。',
      relationPath(data.record.id, related));
  }
  if (tool === 'find_business_entry') return detail(args.query ? '按本轮关键词匹配菜单、页签和记录类型。' : '列出业务模块的入口。',
    data.entries.length ? '找到 ' + data.entries.length + ' 个入口，例如“' + data.entries[0].label + '”。' : '没有匹配的入口。');
  if (tool === 'read_my_work_report') {
    const paths = data.submitted?.map(row => row.workId && link(row.id, '查到已填报的工作', row.workId));
    return detail('按 ' + data.date + ' 核对本人可以填报的工作和已有日报。',
      data.canReport ? '本页列出 ' + data.candidates.length + ' 项可关联工作、' + data.submitted.length + ' 条已填记录和 '
        + data.draft.rows.length + ' 条草稿。' : '当前账号当日没有可用的填报入口。', paths && groupedPaths(paths));
  }
  if (tool === 'read_person_week') {
    const who = name(data.person.id), period = businessPeriod(data.period.start, data.period.end);
    const rows = data.entries.rows;
    const paths = rows.flatMap(row => [
      row.work && link(row.id, ['planned', 'crossWeek'].includes(row.kind) ? '查到安排的工作' : '查到所报的工作', row.work.id),
      row.work && row.project && row.work.id !== row.project.id && link(row.work.id, '查到所属项目', row.project.id),
    ]);
    const complete = data.entries.total === rows.length;
    return detail('按 ' + period + ' 核对' + (who || '选定人员') + '的周内安排、跨周安排和日报，按填报状态分别统计。',
      (complete ? '周内计划 ' + data.person.planned + ' 人时，待确认的填报 ' + data.person.submitted + ' 人时，已确认 '
        + data.person.confirmed + ' 人时' + (data.person.incomplete ? '，有记录缺少可计入的人时' : '')
        : '本页列出 ' + rows.length + ' 条排期和填报记录') + '，本页有 ' + data.missing.rows.length + ' 项安排未见已提交日报。',
      groupedPaths(paths));
  }
  if (tool === 'read_staffing_match') {
    if (data.tasks) return detail('在当前可以安排的任务中筛选' + (args.query ? '与本轮关键词匹配的任务。' : '候选任务。'),
      '本页找到 ' + data.tasks.rows.length + ' 项任务。', groupedPaths(data.tasks.rows.map(row => link(row.id, '查到所属项目', row.project.id))));
    const task = name(data.task.id);
    const paths = [link(data.task.id, '查到所属项目', data.task.project.id)];
    if (!data.candidates) return detail('核对' + (task || '选定任务') + '的计划起止日期和人时。', '安排条件还不完整，尚未核对候选人员。', groupedPaths(paths));
    const rows = data.candidates.rows;
    paths.push(...data.requiredSkills.map(skill => link(data.task.id, '查到所需能力', skill.id)));
    for (const row of rows) {
      for (const allocation of row.allocations) paths.push(link(row.person.id, '查到同期工作安排', allocation.id), link(allocation.id, '查到已安排的任务', allocation.task.id));
      for (const assessment of row.assessments) {
        for (const basis of assessment.evidence) paths.push(link(assessment.skill.id, '经已登记的能力评价查到依据', basis.id));
      }
      for (const leave of row.unavailablePeriods) {
        // 只显示岗位原本可见的请假时段，不使用事由或人员记录标题。
        if (visible.has(leave.id)) paths.push({ kind: '请假', id: leave.id, text: '从人员同期排期查到已批准的请假时段' });
      }
    }
    return detail('按 ' + businessPeriod(data.start, data.end) + ' 和 ' + data.hours + ' 人时，为' + (task || '选定任务') + '比对所需能力、同期安排和请假。',
      '本页核对 ' + rows.length + ' 人，其中 ' + rows.filter(row => row.status === 'recommended').length + ' 人符合当前条件，'
        + rows.filter(row => row.status === 'review').length + ' 人还需核实，' + rows.filter(row => row.status === 'unavailable').length + ' 人本期不可安排。', groupedPaths(paths));
  }
  if (tool === 'read_resource_schedule') {
    if (data.resources) return detail('在当前可预约资源和可选使用方中筛选。', '本页查到 ' + data.resources.rows.length + ' 项资源和 ' + data.uses.rows.length + ' 个使用方。');
    const resource = name(data.resource.id);
    if (!data.window) return detail('核对' + (resource || '所选资源') + '的预约日期。', '起止日期还不完整，尚未核算可用量。');
    return detail('按 ' + businessPeriod(data.window.start, data.window.end) + ' 核对' + (resource || '所选资源') + '的占用和校准时段'
      + (typeof data.canConfirm === 'boolean' ? '，对照已确认容量核算每个时段的占用。' : '。'),
      '本页查到 ' + data.bookings.rows.length + ' 项可见预约、' + data.calibrations.rows.length + ' 条校准记录。'
      + (data.canConfirm === true ? '当前条件允许预约。' : data.canConfirm === false ? '当前条件还不能确认预约。' : '尚缺核算剩余容量的条件。'),
      resourcePaths(data, data.bookings.rows, data.calibrations.rows, link));
  }
}
