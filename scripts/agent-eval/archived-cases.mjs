import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { ruleSuites } from './specialized-rules.mjs';
import { modelSuites } from './specialized-models.mjs';

const key = row => JSON.stringify([row.id, row.inputDigest ?? null]);

// 原题和留出题有些仅存编号。相同编号下保留全部不同的输入摘要，不继承任何旧成绩。
export function archiveInputs(reports) {
  const cases = new Map();
  let count = 0;
  for (const report of reports) {
    count++;
    if (!Array.isArray(report?.cases) || !report.cases.length) throw new Error('历史评测报告须包含逐题记录');
    for (const row of report.cases) {
      const { id, taskType, category, dataset, inputDigest, sample, method } = row;
      if (![id, taskType, category].every(s => typeof s === 'string' && s.trim())) throw new Error('历史题缺少编号、任务类型或场景');
      if ((dataset === 'generalization' || inputDigest !== undefined) && !/^[a-f0-9]{64}$/u.test(inputDigest))
        throw new Error('历史题缺少有效的输入摘要 ' + id);
      const previous = cases.get(key(row));
      if (previous && (previous.taskType !== taskType || previous.category !== category || previous.dataset !== dataset))
        throw new Error('同一历史题的类型或场景不一致 ' + id);
      // 只有执行器的合成样本能脱离现有生成器独立回放。HTTP 缺实参的旧题必须明确记为不可重放。
      const fact = inputDigest && method === '业务执行器' && sample && { sample, method };
      if (!previous || (!previous.sample && fact)) cases.set(key(row), { id, taskType, category, dataset, inputDigest, ...fact });
    }
  }
  if (!count) throw new Error('未提供历史报告');
  return { reports: count, cases: [...cases.values()] };
}

export async function replayArchive(archive, current) {
  const started = performance.now();
  const { cases } = archiveInputs([archive]);
  const results = new Map(current.map(row => [key(row), row]));
  const report = { total: cases.length, passed: 0, idOnly: 0, reused: 0, replayed: [], missing: [], failed: [] };
  let models, suites;
  try {
    for (const row of cases) {
      const { id, taskType, category, inputDigest, sample } = row;
      if (!inputDigest) report.idOnly++;
      const currentRow = results.get(key(row));
      if (currentRow && currentRow.taskType === taskType && currentRow.category === category && currentRow.dataset === row.dataset) {
        report.reused++;
        if (currentRow.passed === true) report.passed++;
        else report.failed.push({ id, inputDigest });
        continue;
      }
      if (!suites) {
        models = modelSuites();
        suites = [...ruleSuites, ...models.suites];
      }
      const suite = suites.find(([type]) => type === taskType);
      const mode = suite?.[1].indexOf(category) ?? -1;
      if (!sample || mode < 0 || !id.includes('/泛化-v1/')) {
        report.missing.push({ id, inputDigest });
        continue;
      }
      const digest = createHash('sha256').update(JSON.stringify({ taskType, category, sample })).digest('hex');
      if (digest !== inputDigest) throw new Error('历史样本与输入摘要不符 ' + id);
      const result = { id, inputDigest, passed: false };
      const time = performance.now();
      try {
        // 旧周投入样本把分配结束日记作 end。继续核对分配跨周情况，不能丢掉分配记录。
        const facts = taskType === 'department.weekly-effort' && sample.end && !sample.allocationEnd
          ? { ...sample, allocationEnd: sample.end } : sample;
        await suite[2](facts, mode);
        result.passed = true;
        report.passed++;
      } catch (error) {
        result.detail = String(error.message).slice(0, 180);
        report.failed.push({ id, inputDigest });
      }
      result.durationMs = performance.now() - time;
      report.replayed.push(result);
    }
  } finally { models?.close(); }
  return { ...report, elapsedMs: Math.round(performance.now() - started) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { list: { type: 'string' }, out: { type: 'string' } } });
  function* reports() {
    for (const filename of readFileSync(values.list, 'utf8').split(/\r?\n/u).filter(Boolean))
      yield JSON.parse(readFileSync(filename, 'utf8').replace(/^\uFEFF/u, ''));
  }
  const inputs = archiveInputs(reports());
  writeFileSync(values.out, JSON.stringify(inputs) + '\n', { encoding: 'utf8', flag: 'wx' });
  console.log('历史评测报告 ' + inputs.reports + ' 份，去重后 ' + inputs.cases.length + ' 项');
}
