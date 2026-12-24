import { isIP } from 'node:net';
import { catalog, isA } from './catalog.mjs';
import { isRegisteredSourceCatalog } from '../records/provenance.ts';
import { nextCalendarDate, validCalendarDate } from '../../shared/time/time.mjs';

const values = (row, key) => row[key] == null ? [] : Array.isArray(row[key]) ? row[key] : [row[key]];
const has = (row, key) => row[key] !== undefined && row[key] !== null;
const label = (key) => catalog.attributes[key]?.name || catalog.relations[key]?.name || key;

function fail(code, record, field, message) {
  const error = new Error(`${record.id || '记录'}${field ? ` · ${label(field)}` : ''}：${message}`);
  Object.assign(error, { name: 'ValidationError', code, recordId: record.id, field });
  throw error;
}

export function validDateTime(value) {
  return /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.test(value)
    && validCalendarDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
}

function checkSchema(value, rule, record, field = '') {
  const reject = (message) => fail('结构检查', record, field, message);
  if (rule.$ref) return checkSchema(value, catalog.schema.$defs[rule.$ref.split('/').at(-1)], record, field);
  const types = Array.isArray(rule.type) ? rule.type : [rule.type];
  const matches = (type) => type === undefined
    || (type === 'null' ? value === null
      : type === 'array' ? Array.isArray(value)
        : type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
          : type === 'integer' ? Number.isSafeInteger(value)
            : type === 'number' ? typeof value === 'number' && Number.isFinite(value)
              : typeof value === type);
  if (!types.some(matches)) reject('字段类型不正确。');
  if (rule.anyOf && !rule.anyOf.some((option) => {
    try { checkSchema(value, option, record, field); return true; } catch { return false; }
  })) reject('字段不符合允许的类型或格式。');
  if (value === null) return;
  if (Array.isArray(value)) {
    if (rule.minItems !== undefined && value.length < rule.minItems) reject(`至少需要 ${rule.minItems} 项。`);
    if (rule.maxItems !== undefined && value.length > rule.maxItems) reject(`最多允许 ${rule.maxItems} 项。`);
    value.forEach((item) => checkSchema(item, rule.items || {}, record, field));
  } else if (typeof value === 'object') {
    for (const key of rule.required || []) if (!Object.hasOwn(value, key)) fail('结构检查', record, key, '缺少必填字段。');
    for (const [key, item] of Object.entries(value)) {
      if (!Object.hasOwn(rule.properties || {}, key)) {
        if (rule.additionalProperties === false) fail('结构检查', record, key, '本类未定义此字段。');
      } else checkSchema(item, rule.properties[key], record, key);
    }
  } else if (typeof value === 'string') {
    if (rule.pattern && !new RegExp(rule.pattern, 'u').test(value)) reject('字段格式不符合规范。');
    if (rule.format === 'date' && !validCalendarDate(value)) reject('日期必须是有效的 YYYY-MM-DD 格式。');
    if (rule.format === 'date-time' && !validDateTime(value)) reject('请输入有效的日期和时间。');
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value)) reject('数值必须是有限数。');
    if (rule.minimum !== undefined && value < rule.minimum) reject(`数值不能小于 ${rule.minimum}。`);
    if (rule.maximum !== undefined && value > rule.maximum) reject(`数值不能大于 ${rule.maximum}。`);
  }
}

function validNetwork(cidr) {
  if (typeof cidr !== 'string') return false;
  const parts = cidr.split('/');
  if (parts.length > 2 || (parts[1] !== undefined && !/^\d+$/.test(parts[1]))) return false;
  let address = parts[0];
  const family = isIP(address);
  if (!family || address.includes('%')) return false;
  const bits = family === 4 ? 32 : 128;
  const prefix = parts[1] === undefined ? bits : Number(parts[1]);
  if (prefix > bits) return false;
  let number;
  if (family === 4) number = address.split('.').reduce((result, part) => (result << 8n) + BigInt(part), 0n);
  else {
    if (address.includes('.')) {
      const tail = address.slice(address.lastIndexOf(':') + 1).split('.').map(Number);
      address = `${address.slice(0, address.lastIndexOf(':') + 1)}${((tail[0] << 8) + tail[1]).toString(16)}:${((tail[2] << 8) + tail[3]).toString(16)}`;
    }
    const [left, right] = address.split('::');
    const first = left ? left.split(':') : [];
    const last = right ? right.split(':') : [];
    const groups = address.includes('::') ? [...first, ...Array(8 - first.length - last.length).fill('0'), ...last] : first;
    number = groups.reduce((result, part) => (result << 16n) + BigInt(`0x${part}`), 0n);
  }
  return (number & ((1n << BigInt(bits - prefix)) - 1n)) === 0n;
}

export function validateAll(records) {
  return validateGroup(records, new Map());
}

// 仅用于事务内连续新增。旧记录已完整校验，失败的新增组不进入下一组的引用范围。
export function appendValidator(records) {
  let index = new Map();
  validateGroup(records, index);
  return additions => {
    const next = new Map(index);
    validateGroup(additions, next);
    index = next;
  };
}

function validateGroup(records, index) {
  if (!Array.isArray(records)) throw new Error('记录集合必须是数组。');
  const warnings = [];
  const warn = (code, record, field, message) => warnings.push({ code, recordId: record.id, field, message });
  for (const record of records) {
    if (!record || typeof record !== 'object') throw new Error('记录必须是对象。');
    if (typeof record.id !== 'string' || !record.id.trim()) fail('C01', record, 'entityId', '统一标识不能为空。');
    if (!Object.hasOwn(catalog.classes, record.type)) fail('结构检查', record, '', '对象类型不在本体模型中。');
    if (index.has(record.id)) fail('C01', record, 'entityId', '统一标识重复，一个对象只能登记一次。');
    checkSchema(record.data, catalog.schema.$defs[record.type], record);
    if (record.data.entityId !== record.id) fail('C01', record, 'entityId', '记录编号与统一标识必须一致。');
    if (!Number.isSafeInteger(record.version) || record.version < 1) fail('结构检查', record, '', '记录版本必须是正整数。');
    if (typeof record.archived !== 'boolean' || typeof record.frozen !== 'boolean') fail('结构检查', record, '', '归档和冻结标记必须是布尔值。');
    if (!validDateTime(record.createdAt) || !validDateTime(record.updatedAt)) fail('结构检查', record, '', '创建时间或更新时间无效。');
    index.set(record.id, record);
  }
  for (const record of records) {
    for (const field of catalog.effectiveSlots[record.type]) {
      const relation = catalog.relations[field];
      if (!relation) continue;
      const targets = values(record.data, field);
      if (new Set(targets).size !== targets.length) fail('C02', record, field, '不能重复关联同一对象。');
      for (const id of targets) {
        const other = index.get(id);
        if (!other) fail('C02', record, field, `关联对象 ${id} 不存在。`);
        if (!relation.to.some((type) => isA(other.type, type))) fail('C02', record, field, `需要${relation.to.map((type) => catalog.classes[type].name).join('或')}，不能关联${catalog.classes[other.type].name}。`);
        const inverse = catalog.relations[relation.inverse];
        if (inverse && ['1', '0..1'].includes(inverse.count)) {
          const reverse = values(other.data, inverse.id);
          if (reverse.length && (reverse.length !== 1 || reverse[0] !== record.id)) fail('C03', record, field, `与 ${id} 的${inverse.name}关系矛盾。`);
        }
      }
    }
  }
  const target = (row, field) => index.get(row[field])?.data;
  for (const record of records) {
    const { type, data: row } = record;
    const reject = (code, field, message) => fail(code, record, field, message);
    const pairs = [['plannedStart', 'plannedEnd'], ['actualStart', 'actualEnd'], ['effectiveFrom', 'effectiveTo']];
    if (isA(type, 'TimePeriod')) pairs.push(['periodStart', 'periodEnd']);
    for (const [start, end] of pairs) {
      if (has(row, start) && has(row, end) && (row[end] < row[start] || (start === 'periodStart' && row[end] === row[start]))) reject('C04', end, `${label(end)}必须${start === 'periodStart' ? '晚于' : '不早于'}${label(start)}。`);
    }
    if (row.validThrough && row.effectiveTo) {
      if (nextCalendarDate(row.validThrough) !== row.effectiveTo) reject('C05', 'effectiveTo', '失效边界必须是含当日截止日期的次日。');
    }
    if (has(row, 'effortValue') !== has(row, 'effortUnit')) reject('C06', 'effortValue', '工时数值和单位必须同时填写或同时省略。');
    if (has(row, 'quantity')) {
      if (!row.unitCode) reject('C06', 'unitCode', '填写数量时必须说明单位。');
      if (['BOMLine', 'ProcurementLine'].some((cls) => isA(type, cls)) && row.quantity <= 0) reject('C06', 'quantity', 'BOM或采购明细数量必须为正数。');
      if (isA(type, 'InventoryRecord') && row.quantity < 0) reject('C06', 'quantity', '库存数量不能为负数。');
    }
    if (has(row, 'depreciationYears') && row.depreciationYears <= 0) reject('C06', 'depreciationYears', '折旧年限必须为正数。');
    if (isA(type, 'MetricObservation') && has(row, 'numericValue') && has(row, 'textValue')) reject('C07', 'numericValue', '同一次观测不能同时填写数值和非数值结果。');
    if (isA(type, 'Task') && row.parentTask && target(row, 'parentTask').taskInProject !== row.taskInProject) reject('C08', 'parentTask', '父子任务必须属于同一主项目。');
    if (isA(type, 'TestResult') && !values(target(row, 'resultOfExecution'), 'executesCase').includes(row.resultForCase)) reject('C09', 'resultForCase', '该用例不在对应测试执行的用例清单中。');
    if (isA(type, 'ExaminationRound')) {
      for (const id of values(row, 'replySubmission')) if (index.get(id).data.submissionFor !== row.examinationCase) reject('C10', 'replySubmission', '答复材料与本轮审查必须属于同一申报。');
    }
    if (isA(type, 'FeeObligation') && row.amountFor !== row.feeCase) reject('C11', 'amountFor', '应缴费用的金额归属与申报归属必须一致。');
    if (isA(type, 'AcceptanceRecord')) {
      const batch = target(row, 'acceptanceOf');
      if (has(batch, 'quantity') && row.unitCode && row.unitCode === batch.unitCode) {
        if (row.acceptedQuantity > batch.quantity) reject('C12', 'acceptedQuantity', '验收数量不能超过同单位的批次提交数量。');
      } else warn('C12', record, 'acceptedQuantity', '缺少可比较的批次数量或单位，验收数量上限待核对。');
    }
    if (has(row, 'cidr') && !validNetwork(row.cidr)) reject('C13', 'cidr', '网络段格式无效或包含主机地址，请填写规范CIDR网络段。');
    if (row.isSynthetic !== true && !values(row, 'sourcedFrom').length && !isRegisteredSourceCatalog(record)) {
      if (row.isSynthetic === false) reject('C14', 'sourcedFrom', '非合成记录必须关联来源记录。');
      warn('C14', record, 'sourcedFrom', '来源与合成标记未明确，来源待核对。');
    }
  }
  for (const field of ['orgUnitOf', 'parentRequirement', 'subprojectOf', 'parentTask', 'hostedOn', 'replacesPrice', 'environmentResource', 'dependsOn']) {
    const done = new Set();
    const active = new Set();
    const visit = (id) => {
      if (field === 'dependsOn' && !isA(index.get(id).type, 'Task')) return;
      if (active.has(id)) fail(field === 'dependsOn' ? 'PRD04' : 'C15', index.get(id), field, field === 'dependsOn' ? '任务依赖存在自指或循环。' : '上下级关系存在自指或循环。');
      if (done.has(id)) return;
      active.add(id);
      for (const next of values(index.get(id).data, field)) visit(next);
      active.delete(id);
      done.add(id);
    };
    for (const record of records) visit(record.id);
  }
  return { recordCount: records.length, warnings, checkedPreconditions: catalog.prechecks.map((item) => item.id), checkedBusinessConstraints: ['PRD04'], businessRulesFullyVerified: false };
}

export function validateRecord(record, records) {
  const existing = [...records];
  const position = existing.findIndex((item) => item.id === record.id);
  if (position < 0) existing.push(record);
  else existing[position] = record;
  return validateAll(existing);
}
