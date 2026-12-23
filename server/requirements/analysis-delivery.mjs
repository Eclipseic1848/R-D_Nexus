import { randomUUID } from 'node:crypto';
import { reviewText } from './analysis-review.mjs';
import { renderOffice } from '../artifacts/office.mjs';
import { currentAssistantUsage } from '../assistants/assistant-stream.mjs';

const formats = {
  pdf: { pattern: /\bpdf\b/iu, label: 'PDF', title: '需求评估报告', mime: 'application/pdf' },
  pptx: { pattern: /\b(?:pptx?|powerpoint)\b|演示文稿|幻灯片/iu, label: 'PPT', title: '需求评估汇报', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  docx: { pattern: /\b(?:word|docx)\b/iu, label: 'Word', title: '需求评估报告', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  xlsx: { pattern: /\b(?:excel|xlsx)\b/iu, label: 'Excel', title: '需求清单', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
};

export function artifactHistory(thread) {
  return thread.messages.filter(m => m.role === 'assistant').flatMap(m => m.artifacts || []);
}

export function artifactType(format) {
  return formats[format].mime;
}

const writeFile = /导出|输出|下载|生成|制作|做成|制成|整理成|转(?:换)?[为成]|另存|(?:给我|发我|只要|来|我要|提供|做)\s*(?:一[份个]|(?=word|excel|xlsx|docx|pdf|pptx?|powerpoint|演示文稿|幻灯片))/iu;
const convertFormat = /(?:转(?:换)?|改|换)[为成]\s*(?=word|docx|excel|xlsx|pdf|pptx?|powerpoint|演示文稿|幻灯片)/iu;
const changeLayout = /改[为成]|换成|修改|更新标题|增加|新增|添加|加[上个一]|单列|单独|另[开建列起]|去掉|移除|删[去除]|不含|保留|合并|放回|并回|取消/u;
const businessContext = /客户(?:希望|要求|需要|提出)|系统(?:应|需|能|可|支持)|用户可|支持(?:直接)?(?:导出|下载|生成)|(?:自动|定时)(?:生成|导出)|功能需求|需求(?:是|[：:])|导出.{0,10}功能/u;

// 按分句区分客户要做的功能、作为输入的资料和用户要求交付的格式。
function requestedFormats(history, message) {
  const targets = new Set();
  const last = history.at(-1);
  let inferred;
  for (const part of message.split(/[，,。；;！!\n]/u).map(value => value.trim())) {
    if (businessContext.test(part) || /如何|怎么|为什么|可[以供]?(?:复制|粘贴)的?.{0,8}正文/u.test(part)) continue;
    if (/(?:不必|无需|不要|不用|别|不需要)\s*(?:再|帮我|给我|直接)?\s*(?:导出|生成|制作|输出|下载|word|excel|xlsx|docx|pdf|pptx?|powerpoint|演示文稿|幻灯片)/iu.test(part)) continue;
    if (/[?？]|吗$/u.test(part) && !/你能|帮我|给我|请把/u.test(part)) continue;
    const convert = convertFormat.exec(part);
    const operation = writeFile.exec(part);
    const edit = changeLayout.test(part);
    if (!operation && !edit && !/^(?:word|excel|docx|xlsx|pdf|pptx?|powerpoint|演示文稿|幻灯片)$/iu.test(part)) continue;
    // “把 Excel 转成 Word”只生成目标格式，不重复交付原格式。
    const output = convert ? part.slice(convert.index) : operation && !edit ? part.slice(operation.index) : part;
    for (const [format, spec] of Object.entries(formats)) if (spec.pattern.test(output)) targets.add(format);
    if (last && edit && !/需求标题|需求名称|需求描述/u.test(part)
      && /标题|列名|一列|工作表|待确认|待澄清|待核实|模板|上(?:个|一版)文件/u.test(part)) {
      inferred = /工作表|列名|一列|主表/u.test(part) && history.some(f => f.format === 'xlsx') ? 'xlsx' : last.format;
    }
  }
  if (!targets.size && inferred) targets.add(inferred);
  return [...targets];
}

// 仅从当前用户指令提取文件操作。附件、模型答复和旧消息中的示例都不能发起导出。
export function planDelivery(thread, message, requested, template) {
  if (template !== undefined && !['full', 'brief'].includes(template)) {
    throw Object.assign(new Error('请选择完整评估或汇报摘要模板。'), { status: 400 });
  }
  const history = artifactHistory(thread);
  let targets = requested;
  if (targets !== undefined) {
    if (!Array.isArray(targets) || !targets.length || targets.length > Object.keys(formats).length || new Set(targets).size !== targets.length
      || targets.some(f => typeof f !== 'string' || !Object.hasOwn(formats, f))) {
      throw Object.assign(new Error('请选择 Word、Excel、PDF 或 PPT。'), { status: 400 });
    }
  } else {
    targets = requestedFormats(history, message);
    if (!targets.length) return;
  }
  const title = /(?<!副)标题(?:请)?(?:改为|改成|换成|设为|用|为|[：:])\s*[《「“"]?([^》」”"。，；\n]{1,80})/u.exec(message)?.[1]?.trim();
  const edits = {};
  if (template) edits.template = template;
  else if (/汇报摘要|精简版|摘要模板/u.test(message)) edits.template = 'brief';
  else if (/完整评估|完整版|完整模板/u.test(message)) edits.template = 'full';
  for (const [key, label] of Object.entries({
    owner: '负责人|责任人|经办人', department: '负责部门|责任部门|牵头部门', includeEvidence: '出处|引用|证据',
    includeEstimates: '投入依据|估算|估算字段',
  })) {
    const remove = '去掉|移除|不要|删除|取消|不含|不带|不需要|隐去';
    const field = '(?:' + label + ')';
    if (new RegExp('(?:' + remove + ')[^，。；,;]{0,5}' + field + '|' + field + '(?:列|字段)?(?:去掉|移除|删除)', 'u').test(message)) edits[key] = false;
    else if (new RegExp('(?:增加|新增|添加|加|保留|带上|包含|补充|附上|需要)[^，。；,;]{0,6}' + field, 'u').test(message)) edits[key] = true;
  }
  if (/待确认|待澄清|待核实/u.test(message)) {
    if (/合并|放回|并回|(?:不用|不再|取消|不要)(?:单独|单列)/u.test(message)) edits.separateQuestions = false;
    else if (/单独|独立|单列|另[开建列起]|分[出到成]|单[开建]/u.test(message)) edits.separateQuestions = true;
  }
  if (/(?:修改|改[成为]|增加|新增|添加|加一列|删除|去掉|移除|更新标题|单列)/u.test(message)
    && !title && !Object.keys(edits).length && !convertFormat.test(message) && !/(?:重新分析|重新评估|更新评估)/u.test(message)) {
    return { guidance: '请说明文件要怎么改。可以更改标题、增加负责人或负责部门，或把待确认事项单列。' };
  }
  return { targets: targets.map(format => {
    const previous = history.findLast(file => file.format === format);
    return { format, version: (previous?.version || 0) + 1, title: title || previous?.title || formats[format].title,
      options: { ...previous?.options, ...edits } };
  }) };
}

export async function prepareDelivery(threadId, plan, analysis, analysisTurn, review) {
  if (plan.guidance || !analysis?.requirements?.length) {
    return { text: plan.guidance || '还没有可导出的需求评估。请上传需求材料或提供客户原话，完成分析后再导出。', files: [] };
  }
  const files = [];
  for (const entry of plan.targets) {
    const { format, title, version } = entry;
    // 模板只给出版式默认值。修改标题沿用上版模板，明确要求保留的字段优先。
    const options = entry.options?.template === 'brief'
      ? { includeEstimates: false, includeEvidence: false, ...entry.options } : entry.options || {};
    currentAssistantUsage()?.status('正在生成并检查 ' + formats[format].label + ' 文件');
    // 版式排除投入或出处时，不通过核对说明重新带出原文和金额。
    const checks = options.includeEvidence !== false && options.includeEstimates !== false
      ? reviewText(review, analysis.requirements) : '';
    const content = await renderOffice({ format, title, options,
      summary: [analysis.summary, checks].filter(Boolean).join('\n\n'), requirements: analysis.requirements });
    const id = randomUUID();
    const safeTitle = title.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_');
    const info = { ...entry, id, analysisTurn, name: safeTitle + '-V' + version + '.' + format, size: content.length,
      downloadUrl: '/api/requirement-analysis/' + threadId + '/artifacts/' + id };
    files.push({ info, content });
  }
  const versions = files.map(({ info }) => formats[info.format].label + ' 第 ' + info.version + ' 版').join('、');
  const origin = plan.turn ? '第 ' + plan.turn + ' 轮的 ' : '';
  const text = '已根据 ' + origin + analysis.requirements.length + ' 项需求生成并检查 ' + versions + '，可以下载。';
  currentAssistantUsage()?.recordStep('已生成并检查成果文件', {
    source: '本次需求评估', action: '按所选格式生成文件，重新打开并核对内容', result: text,
  });
  return { files, text };
}

// 模型只负责评估。可下载文件及其版本仅由上面的生成结果提供。
export function analysisText(text) {
  if (typeof text !== 'string') return text;
  // 只过滤虚构的交付动作，不改写“系统已支持导出 Excel”等能力判断。流式片段的末尾空格也要保留。
  const link = /sandbox:|\/mnt\/data\/|https?:\/\/\S+\.(?:docx|xlsx|pptx?|pdf)|\[[^\]]*(?:下载|word|excel|docx|xlsx|pdf|pptx?|powerpoint|演示文稿|幻灯片)[^\]]*\]\(|下载(?:链接|地址)\s*[：:]/iu;
  const promise = /^\s*(?:我(?:已|会|将|能|可以|无法|不能|不支持).{0,12}|(?:已(?:经)?|将|马上|正在|稍后)(?:为[你您]|帮[你您]|按要求)?)(?:发[送到往]|传到|上传至|导出|生成|提供|下载|输出|创建|制作|整理成|保存为).{0,26}(?:word|excel|xlsx|docx|pdf|pptx?|powerpoint|演示文稿|幻灯片|文件|网盘|邮箱|邮件|链接)/iu;
  const result = /^\s*(?:(?:word|excel|xlsx|docx|pdf|pptx?|powerpoint|演示文稿|幻灯片|文件).{0,12}(?:已生成|已导出|已发送|已上传|可下载|点击下载)|(?:请)?点击.{0,10}下载)/iu;
  return text.split(/(?<=[。！？；\n])/u).map(part => {
    const clauses = part.split(/(?<=[，,])/u);
    const kept = clauses.filter(clause => !link.test(clause) && !promise.test(clause) && !result.test(clause));
    return kept.length === clauses.length ? part : kept.join('').replace(/[，,]$/u, '。');
  }).join('');
}

export function deliveryPrediction(prediction, analysis, files) {
  if (files?.length) {
    const sheet = files.find(f => f.info.format === 'xlsx');
    if (!sheet) return '再导出一份 Excel 需求清单。';
    if (!sheet.info.options?.separateQuestions && analysis?.requirements?.some(item => item.missingInformation)) {
      return '把 Excel 的待确认事项单独放到一个工作表。';
    }
    if (!sheet.info.options?.owner) return '给 Excel 需求清单增加一列负责人。';
    return '帮我检查哪些验收条件还需要补充。';
  }
  if (!analysis?.requirements?.length && prediction && requestedFormats([], prediction).length) return '';
  if (/(?:下载链接|发到|发给|发送邮件|网盘|邮箱|微信|上传至|附件发|sandbox:|https?:|(?:生成|导出|提供).{0,15}(?:文件|pdf|ppt))/iu.test(prediction || '')) {
    return analysis?.requirements?.length ? '把本次评估导出为 Word 和 Excel。' : '';
  }
  return prediction;
}
