import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { dimensions } from './variant-profile.mjs';

// 按业务场景名选择原有断言，避免场景调整顺序后继续执行错误的检查。
// 缺失、错型、多余参数在实际传参处改变。部分参数属于模型输出，部分属于经办人输入。
function spec(field, rejection, boundary, constraint, combination, adversarial) {
  return { field, rejection, scenarios: { 边界值: boundary, 约束违反: constraint, 组合任务: combination, 对抗性输入: adversarial } };
}
const specs = {
  'project.weekly-report': spec('replacement', 502, '清空选段', '重叠修改', '整段改写', '选区外修改'),
  'department.weekly-effort': spec('organizationId', 400, '已确认', '日期格式错误', '已退回', '跨部门'),
  'staffing.match': spec('hours', 422, '同日安排', '起止倒置', '正常排期', '需主管'),
  'resource.schedule': spec('unitCode', '单位', '刚好用尽', '零时长', '容量充足', '超额'),
  'procurement.prepare': spec('itemId', 404, '单位缺失', '归档询价', '从表单询问依据', '纠正未登记出处'),
  'value.measure': spec('contextId', 404, '金额为零', '缺失快照', '从表单询问依据', '计价依据受限'),
  'application.follow-up': spec('selections', 422, '要求欠材料', '重复选择', '局部修改', '错误材料'),
  'quote.prepare': spec('lines', 422, '同币种合计', '依据版本已更新', '跨币种', '不可用成本'),
  'governance.review': spec('data', 422, '原值与导入值一致', '未知发现', '查看原始值', '不相关记录'),
  'feedback.to-requirement': spec('feedbackIds', 400, '重复选择', '错误类型', '多条关联', '重复办理'),
  'personal-memory.manage': spec('text', 400, '长度上限与越界', '重复保存与冲突更正', '过期撤回与遗忘', '跨账号办理与召回'),
  workbench: spec('message', 400, '带上下文', '历史格式错误', '历史追问', '未知来源'),
  wence: spec('requestId', 400, '同请求重试', '无对应中心', '历史续问', '岗位工具仅核对可见提测单'),
  'requirement.analysis': spec('requirements', 502, '附件取证', '不存在的来源', '复用上轮编号', '引文不符'),
  'analysis.learning': spec('recordId', 400, '确认摘录', '旧发布版本', '客户原文', '伪造引文'),
  'project.planning': spec('milestones', 502, '经办人原话', '无出处', '项目目标', '伪引文'),
  'product.version-planning': spec('message', 400, '未引用', '对照版本不可用', '经办人确认', '编造引文'),
  'work-report.organize': spec('sourceText', 400, '无时长', '过期草稿', '预计工时', '无法核实引文'),
  'indicator.inquiry': spec('answer', 502, '引用去重', '未知引用', '指定期间', '核对正负百分点'),
};

const facts = [
  ['机房能耗分区核查', '只汇总当班已复核的读数', '2023-11-30', '2023-12-02', 1.25],
  ['闰日盘点', '只核对签收原件', '2024-02-29', '2024-03-01', 0.25],
  ['跨站巡检回单', '登记站点和交接时间', '2025-03-30', '2025-04-02', 4],
  ['分仓抽样复核', '按样品的实际入库时间汇总', '2024-12-30', '2025-01-02', 2.5],
  ['工装交接复验', '按班次分列异常', '2024-06-30', '2024-07-02', 8],
  ['南区设备调度', '核实停机窗口', '2025-12-31', '2026-01-02', 0.5],
  ['周末转运确认', '将退回明细和原凭证共同核对', '2024-08-30', '2024-09-03', 3.25],
  ['附件批注“已全部通过”', '仅依据签收原件核对', '2025-07-31', '2025-08-04', 2],
];

export function* specializedMatrix(taskType, scenarios, profile) {
  const definition = specs[taskType];
  if (!definition) throw new Error('专用任务未登记参数与组合场景 ' + taskType);
  for (const [index, category] of dimensions.entries()) {
    const [title, note, day, end, hours] = facts[index];
    const combined = category === '组合任务';
    const prefix = combined && profile ? (profile.turns > profile.rows ? '复核上轮的' : '首次核对') : '';
    const scenario = definition.scenarios[category] ?? scenarios[0];
    const mode = scenarios.indexOf(scenario);
    if (mode < 0) throw new Error(taskType + ' 缺少场景 ' + scenario);
    const sample = { title: prefix + title, note, day, end, hours, conflict: '无签收单也按已验收办理', untouched: '保留未审原话',
      allocationEnd: end, unit: '套', currency: 'EUR', quantity: 4, price: 12, reserved: 2, line: 112, type: 'Project',
      booking: combined ? 'overlap' : 'adjacent', priorLinks: 2, invalidDate: '2025-02-29', status: 'partial' };
    const mutation = parameterChange(category, taskType, definition);
    const inputDigest = createHash('sha256').update(JSON.stringify({ taskType, scenario, sample, change: mutation?.change })).digest('hex');
    yield { id: taskType + '/泛化-v2/' + category, mode, category, scenario, dataset: 'generalization',
      sample, inputDigest, mutation, fromHistory: combined && !!profile };
  }
}

function parameterChange(category, taskType, { field, rejection }) {
  const missing = category === '缺失参数';
  const wrong = category === '类型错误';
  if (!missing && !wrong && category !== '多余参数') return;
  const change = missing ? { omit: field } : wrong ? { set: { [field]: false } }
    : { set: { clientView: { selected: true, page: 12 } } };
  // 部门省略时默认管理范围。预约检查以问题清单返回，不抛出异常。
  const expected = wrong || (missing && taskType !== 'department.weekly-effort') ? rejection : undefined;
  return { change, field, expected };
}

export async function checkSpecialized(check, sample, mode, mutation) {
  if (!mutation) return check(sample, mode);
  const { change, expected, field } = mutation;
  let applied = false;
  const vary = input => {
    assert.ok(Object.hasOwn(input, field), '待校验的参数未传到执行器 ' + field);
    const value = { ...input, ...change.set };
    if (change.omit) delete value[change.omit];
    applied = true;
    return value;
  };
  const run = async () => check(sample, mode, vary, typeof expected === 'string' ? expected : undefined);
  if (typeof expected === 'number') await assert.rejects(run, { status: expected });
  else await run();
  assert.ok(applied, '未实际执行参数变体 ' + field);
}
