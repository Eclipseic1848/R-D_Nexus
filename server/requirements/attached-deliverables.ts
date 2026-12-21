type Assessment = {
  id: string; title: string; scope: string; acceptanceCriteria: string; description?: string; missingInformation?: string;
  people?: string | null; hours?: string | null; cost?: string | null;
  evidence: { sourceId: string; quote: string; fields: string[] }[];
};

const compact = (s: string) => s.replace(/\s+/gu, '');
const independent = /(?:独立|单独|分别|分开|另行|单列).{0,6}(?:采购|验收|计价|计费|付费|报价|结算|履约)|单价|费用另计/u;
const accompanying = /随(?:附|货|件|(?!时|需|后).{1,16}(?:交付|提交|提供|附上))|并附|附带|一并(?:提交|提供|交付)/u;
const requirementFields = new Set(['description', 'scope', 'acceptanceCriteria']);

function attachedIn(quote: string, name: string) {
  // “随设备提交报告”中的报告是附属项，“随报告提交证明”中的报告不是。
  return compact(quote).split(/[，。；]/u).some(part => part.includes(name)
    && part.split(name).some(text => accompanying.test(text)));
}

function covers(parent: Assessment, item: Assessment, name: string) {
  if (parent === item || ![parent.scope, parent.acceptanceCriteria].some(s => compact(s).includes(name))) return false;
  return item.evidence.every(e => parent.evidence.some(ref => ref.sourceId === e.sourceId
    && ref.fields.some(f => requirementFields.has(f)) && !independent.test(compact(ref.quote))
    && compact(ref.quote).includes(compact(e.quote))));
}

// 只归并主项已完整覆盖的随附文档。保留原评估、独立义务和无法唯一归属的条目。
export function groupAttachedDeliverables<T extends Assessment>(items: T[], previous: { id: string }[] = []) {
  const links: { item: T; parent: T }[] = [];
  for (const item of items) {
    if (previous.some(p => p.id === item.id) || item.cost || item.people || item.hours) continue;
    const name = compact(item.title).replace(/[（(](?:文档交付物?|交付文档|文档|随附文档)[）)]$/u, '');
    if (!/(?:报告|记录|证明|文档|手册|说明书|清单|证书|台账)$/u.test(name)) continue;
    const terms = [item.title, item.description, item.scope, item.acceptanceCriteria, item.missingInformation];
    if (terms.some(s => s && independent.test(compact(s)))) continue;
    if (!item.evidence.some(e => attachedIn(e.quote, name))) continue;
    if (item.evidence.some(e => e.fields.some(field => !requirementFields.has(field)))) continue;

    const parents = items.filter(p => covers(p, item, name));
    if (parents.length === 1) links.push({ item, parent: parents[0] });
  }
  // 两项互为依据时不能同时移出清单。
  const owners = new Set(links.map(link => link.parent));
  const attachments = links.filter(link => !owners.has(link.item));
  const attached = new Set(attachments.map(a => a.item));
  return { requirements: items.filter(item => !attached.has(item)), attachments };
}
