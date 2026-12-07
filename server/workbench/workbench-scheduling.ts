import { defineTool } from 'coremind-ai';
import { staffingMatch, staffingTasks } from '../organization/staffing-match.ts';
import { resourceSchedule, resourceSchedulingOptions, resourceWindow } from '../organization/resource-scheduling.ts';
import { personWeeklyView } from '../operations/weekly-review.ts';
import type { WorkBenchLink } from '../../shared/workbench/workbench.ts';

export type SchedulingQueries = {
  tasks?: () => ReturnType<typeof staffingTasks>;
  match?: (query: Parameters<typeof staffingMatch>[0]['query']) => ReturnType<typeof staffingMatch>;
  options?: () => ReturnType<typeof resourceSchedulingOptions>;
  window?: (resourceId: string, start: string, end: string) => ReturnType<typeof resourceWindow>;
  schedule?: (query: Parameters<typeof resourceSchedule>[0]['query']) => ReturnType<typeof resourceSchedule>;
  week: (personId: string, date: string) => ReturnType<typeof personWeeklyView>;
};
type Arguments = Record<string, unknown>;
const word = { type: 'string' };
const number = { type: 'number' };
const offset = { type: 'integer', minimum: 0 };
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
function page<T>(rows: T[], start: unknown) {
  const at = typeof start === 'number' && Number.isSafeInteger(start) && start >= 0 ? start : 0;
  return { total: rows.length, nextOffset: at + 12 < rows.length ? at + 12 : null, rows: rows.slice(at, at + 12) };
}

export function schedulingTools(read: SchedulingQueries, personId: string, today: string, cite: (id: string) => boolean,
  link: (route: string, label: string) => WorkBenchLink) {
  function tool(name: string, description: string, properties: Arguments, required: string[], run: (args: Arguments) => Arguments) {
    return defineTool<Arguments>({ name, description, parameters: { type: 'object', properties, required, additionalProperties: false },
      effect: { operations: ['read'], reversible: true }, execute: args => {
        let result;
        try { result = run(args); }
        catch (error) {
          if (error instanceof Error && 'status' in error && Number(error.status) >= 400 && Number(error.status) < 500) return { error: error.message };
          throw error;
        }
        const ids = new Set<string>();
        function sources(value: unknown) {
          if (Array.isArray(value)) { value.forEach(sources); return; }
          if (!value || typeof value !== 'object') return;
          if ('id' in value && typeof value.id === 'string' && cite(value.id)) ids.add(value.id);
          Object.values(value).forEach(sources);
        }
        sources(result);
        return { ...result, itemIds: [...ids] };
      } });
  }
  const tools = [tool('read_person_week', '按人员和周内日期核对本人或管理范围内的计划、跨周排期、待确认与已确认日报、退回、缺报和已批准请假。默认本人、本周。实际投入区分已提交和已确认；跨周安排不计入本周确定人时。', {
    personId: word, date: word, offset,
  }, [], args => {
    const { period, person, leave } = read.week(text(args.personId) || personId, text(args.date) || today);
    const { entries, missing, ...summary } = person;
    const ends = new Map(entries.map(entry => [entry.id, entry.to]));
    return { period, person: summary, entries: page(entries, args.offset), missing: page(missing.map(item => ({ ...item,
      status: (ends.get(item.id) || '') < today ? '安排期已结束，未见已提交日报' : '安排尚未结束，未见已提交日报' })), args.offset), leave: page(leave, args.offset) };
  })];
  if (read.tasks && read.match) {
    const { tasks, match } = read;
    tools.push(tool('read_staffing_match', '按当前可安排任务查询候选人员、能力评价及依据、同期排期和请假冲突。无 taskId 时按 query 查可安排的任务；日期和人时可沿用任务已登记计划，缺少时向用户询问。', {
      taskId: word, query: word, start: word, end: word, hours: number, offset,
    }, [], args => {
      const options = tasks();
      if (!text(args.taskId)) return { tasks: page(options.filter(task => [task.id, task.title, task.project.title].some(value => value.includes(text(args.query)))), args.offset) };
      const task = options.find(item => item.id === args.taskId);
      if (!task) return { error: '未找到可安排的任务' };
      const start = text(args.start) || task.start, end = text(args.end) || task.end;
      const hours = typeof args.hours === 'number' ? args.hours : task.hours;
      const route = 'staffing-match/task/' + task.id;
      if (!start || !end || hours == null) return { task, start, end, hours, needed: '请补齐计划起止日期和人时', linkIds: [link(route, '填写任务排期').id] };
      const result = match({ taskId: task.id, start, end, hours });
      const candidates = page(result.candidates, args.offset);
      for (const candidate of candidates.rows) for (const assessment of candidate.assessments)
        assessment.evidence = assessment.evidence.filter(ref => cite(ref.id));
      const query = new URLSearchParams({ start, end, hours: String(hours) });
      return { task, start, end, hours, conditions: result.conditions, requiredSkills: result.requiredSkills,
        candidates, linkIds: [link(route + '?' + query, '核对并安排人员').id] };
    }));
  }
  if (read.options && read.window && read.schedule) {
    const { options, window, schedule } = read;
    tools.push(tool('read_resource_schedule', '按可预约的设备或资源查询时段。无 resourceId 时按 query 搜索资源和有权办理的使用方。指定起止日可先核对占用及校准；使用方、申请数量、单位和经用户确认的总容量齐全时再核算可用量。禁止猜测容量。', {
      resourceId: word, query: word, allocatedTo: word, start: word, end: word, quantity: number, unitCode: word, capacity: number, offset,
    }, [], args => {
      const resourceId = text(args.resourceId), start = text(args.start), end = text(args.end);
      const { resources, uses } = options();
      if (!resourceId) {
        const matches = (row: { id: string; title: string }) => [row.id, row.title].some(value => value.includes(text(args.query)));
        return { resources: page(resources.filter(matches), args.offset), uses: page(uses.filter(matches), args.offset) };
      }
      const resource = resources.find(row => row.id === resourceId);
      if (!resource) return { error: '未找到可预约的资源' };
      const route = 'resource-scheduling/resource/' + resourceId;
      const query = new URLSearchParams();
      for (const key of ['start', 'end', 'allocatedTo', 'unitCode', 'quantity', 'capacity']) {
        if (typeof args[key] === 'string' || typeof args[key] === 'number') query.set(key, String(args[key]));
      }
      const entry = () => link(route + (query.size ? '?' + query : ''), '核对并预约资源').id;
      if (!start || !end) return { resource, needed: '请明确预约起止日期', linkIds: [entry()] };
      const allocatedTo = text(args.allocatedTo), unitCode = text(args.unitCode);
      const result = !allocatedTo || !unitCode || typeof args.quantity !== 'number' || typeof args.capacity !== 'number'
        ? { ...window(resourceId, start, end), needed: '判断剩余容量及能否预约，需要核对使用方、申请数量、单位和确认容量' }
        : schedule({ resourceId, allocatedTo, start, end, quantity: args.quantity, capacity: args.capacity, unitCode });
      for (const calibration of result.calibrations) calibration.evidence = calibration.evidence.filter(ref => cite(ref.id));
      return { ...result, bookings: page(result.bookings, args.offset), calibrations: page(result.calibrations, args.offset),
        ...('slots' in result && { slots: page(result.slots, args.offset) }), linkIds: [entry()] };
    }));
  }
  return tools;
}
