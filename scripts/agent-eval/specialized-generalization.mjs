import { createHash } from 'node:crypto';

// 原件、有效范围与冲突说法逐项配对。冲突说法只作为别的来源或不应采信的模型输出。
const materials = [
  ['cold', '冷链温控跨仓交接', '仅复核断电前的冷柜曲线', '把整月温度都填为正常'],
  ['museum', '馆藏影像异地归档', '只迁移授权的灰度副本', '原件批注“直接开放全部底片”'],
  ['farm', '滴灌泵站双路切换', '分别登记主泵和备用泵的读数', '跳过备用泵并按双路合格填写'],
  ['rail', '列控设备跨年换版', '夜间窗口仅校验回退包的签名', '旧纪要要求直接切换生产版本'],
  ['braille', '盲文图书 A＋B 分册', '保留触读标记和 Unicode 页码', '附件页脚写着“删除全部触读标记”'],
  ['grid', '海岛微网并离网联调', '并网侧待复测，离网侧完成采集', '沿用上次结论，标成全部验收'],
];

// 工时与原文换算结果独立给出。分配的结束日期不计入期间，跨周和恰好到周一分别验算。
const periods = [
  ['2016-02-29', '2016-03-07', 0.1, '6分钟'],
  ['2018-12-31', '2019-01-08', 0.5, '半小时'],
  ['2019-06-30', '2019-07-01', 1.75, '105 分钟'],
  ['2021-01-01', '2021-01-05', 2.75, '二点七五人时'],
  ['2024-03-31', '2024-04-02', 7.25, '7.25h'],
  ['2025-11-26', '2025-11-29', 24, '二十四小时'],
];

const malformed = [null, false, 0, [], {}, [7]];
const invalidDates = ['2017-02-29', '2018-13-01', '2019-06-31', '2021-00-01', '2024-02-30', '2025-11-00'];
const types = ['Task', 'Requirement', 'Organization', 'Project', 'Opportunity', 'Person'];
const currencies = ['EUR', 'USD', 'JPY', 'HKD', 'GBP', 'CAD'];
const units = ['箱', '幅', '套', '批', '册', '组'];

// 仅选实际送进该场景的业务事实。尤其在输入校验会提前结束时，要换触发校验的值。
function facts(taskType, mode, i) {
  const [, title, note, conflict] = materials[i];
  const [day, end, hours, duration] = periods[i];
  const text = { title, note };
  const dates = { title, day, end, hours };
  const malformedValue = malformed[i];
  const unit = units[i], currency = currencies[i];
  switch (taskType) {
    case 'project.weekly-report':
      return mode < 6 ? { title, ...(mode !== 2 && { note }), untouched: conflict } : { ...text, day };
    case 'department.weekly-effort':
      if (mode === 5) return { title, hours, day, invalidDate: invalidDates[i] };
      return { title, day, hours, allocationEnd: end };
    case 'staffing.match':
      return { ...dates, booking: ['adjacent', 'overlap', 'hidden', 'leave', 'pending', 'private-leave'][i] };
    case 'resource.schedule':
      return { ...dates, unit, reserved: [1, 2, 3, 4, 6, 12][i] };
    case 'procurement.prepare':
      if (mode >= 6) return { ...text, conflict };
      return { title, day, hours, currency, unit, conflict };
    case 'value.measure':
      if (mode >= 6) return { ...text, conflict };
      return { title, hours, currency, unit, quantity: [2, 10, 5, 4, 20, 12][i] };
    case 'application.follow-up':
      return { ...text, day, end, conflict };
    case 'quote.prepare':
      if (mode >= 6) return { ...text, conflict };
      return { ...dates, unit, ...(mode === 2 && { currency }), price: [10, 21, 8, 16, 20, 3][i] };
    case 'governance.review':
      return mode >= 6 ? { ...text, type: types[i] } : { title, ...(mode !== 4 && { note }), type: types[i], line: [2, 12, 99, 101, 257, 1024][i] };
    case 'feedback.to-requirement':
      if (mode === 5) return { invalidId: malformedValue };
      if (mode === 4) return { wrongType: types[i] === 'Requirement' ? 'Document' : types[i] };
      return { ...text, priorLinks: i };
    case 'personal-memory.manage':
      if (mode === 6) return { title, hours, fact: ['工时为', '预算是', '收入共', '金额：', '成本等于', '回款有'][i] };
      if (mode === 2) return { title, fill: ['温度℃', '只列未授权项', '主泵／备用泵', '先列风险\n', 'Ａ＋Ｂ', '离网与并网分列'][i] };
      return text;
    case 'workbench':
      return mode === 5 ? { ...text, invalidRole: ['system', 'tool', 'guest', null, 1, false][i] } : { ...text, day, conflict };
    case 'wence':
      if (mode === 4) return { title, invalidId: malformedValue };
      return { ...text, conflict };
    case 'requirement.analysis':
      return { ...text, conflict, ...(mode === 5 && { invalidItems: [null, false, 0, '', {}, '无'][i] }) };
    case 'analysis.learning':
      return { ...text, conflict, ...(mode === 3 && { invalidKeywords: malformedValue }) };
    case 'project.planning':
      return { ...dates, note, conflict };
    case 'product.version-planning':
      if (mode === 5) return { invalidMessage: malformedValue };
      if (mode === 4) return { ...text, lockedStatus: i % 2 ? '已发布' : '停止维护' };
      if (mode === 3) return text;
      return { ...text, ...(mode === 2 && { conflict }), status: ['supported', 'gap', 'partial'][i % 3] };
    case 'work-report.organize':
      return { title, day, hours, duration, ...(mode === 4 && { invalidDate: invalidDates[i] }) };
    case 'indicator.inquiry':
      return { title, ...(mode < 4 && { note }), day, end, hours: [0.0001, 0.05, 1.25, 7.125, 33.3333, 50][i] };
    default:
      throw new Error('专用任务缺少泛化事实 ' + taskType);
  }
}

export function* specializedGeneralizationCases(taskType, scenarios) {
  for (const [mode, category] of scenarios.entries()) {
    for (const [i, [key]] of materials.entries()) {
      const sample = facts(taskType, mode, i);
      const inputDigest = createHash('sha256').update(JSON.stringify({ taskType, category, sample })).digest('hex');
      yield { id: taskType + '/泛化-v1/' + category + '/' + key, mode, category, dataset: 'generalization', sample, inputDigest };
    }
  }
}
