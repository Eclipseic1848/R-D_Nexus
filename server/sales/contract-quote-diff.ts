import { comparisonCustomers, contractCounterparts } from '../../shared/sales/contract-comparison.ts';
import { amountInCents, quoteLineAmount, quoteNumber } from '../finance/money.ts';
import { isSignedPrice } from './signed-price.ts';

type BusinessRecord = { id: string; type: string; frozen?: boolean; data: Record<string, unknown> };
const title = (item: BusinessRecord) => String(item.data.nameZh || item.id);
const fields = [['quantity', '数量'], ['unitCode', '单位'], ['serviceTerm', '服务期限'], ['clauseText', '条款']] as const;
const ids = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter(id => typeof id === 'string' && id.length);

function rowsByName(records: BusinessRecord[], pairs: Map<string, string>) {
  const result = new Map<string, BusinessRecord[]>();
  for (const item of records) {
    const key = pairs.get(item.id) || String(item.data.nameZh || '').normalize('NFKC').trim().toLowerCase();
    const group = result.get(key);
    if (group) group.push(item);
    else result.set(key, [item]);
  }
  return result;
}

function signedPair(obligation: BusinessRecord, contract: BusinessRecord, lines: BusinessRecord[], byId: Map<string, BusinessRecord>) {
  const prices = ids(obligation.data.supportedBy).map(id => byId.get(id)).filter(price => price && isSignedPrice(price) && price.data.priceFor === obligation.id);
  const price = prices.length === 1 ? prices[0] : undefined;
  if (!price) return;
  const linked = ids(price.data.aboutEntity);
  const line = linked.length === 1 && lines.find(item => item.id === linked[0]);
  if (!line) return;
  const [ownerId, revisionId] = ids(price.data.supportedBy);
  const owner = byId.get(ownerId), revision = byId.get(revisionId);
  if (!owner || revision?.type !== 'DocumentVersion' || !revision.frozen || !/^\/api\/files\/[\da-f-]+$/iu.test(String(revision.data.fileLocation))) return;
  const scope = ids(revision.data.aboutEntity);
  if (![contract.id, obligation.id, line.id, owner.id].every(id => scope.includes(id))) return;
  return { line, price, owner, revision };
}

function centsText(cents: bigint) {
  const magnitude = cents < 0n ? -cents : cents;
  return `${cents < 0n ? '-' : ''}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, '0')}`;
}

function priceComparison(line: BusinessRecord, obligation: BusinessRecord, price: BusinessRecord) {
  const a = line.data, b = price.data;
  const label = `${title(line)} → ${title(obligation)}`;
  const quoted = quoteNumber(a.unitPrice), signed = quoteNumber(b.unitPrice);
  const missing: string[] = [];
  if (quoted === null) missing.push('报价单价');
  if (signed === null) missing.push('签约单价');
  if (![a.currency, b.currency].every(value => typeof value === 'string' && /^[A-Z]{3}$/u.test(value))) missing.push('币种');
  if (![a.taxBasis, b.taxBasis].every(value => value === '含税' || value === '不含税')) missing.push('税口径');
  if (![a.unitCode, b.unitCode, obligation.data.unitCode].every(value => typeof value === 'string' && value.trim())) missing.push('计价单位');
  if (quoted === null || signed === null || missing.length) return { pending: `${label}：${missing.join('、')}未确认。` };
  const basis = `报价单价 ${quoted} ${a.currency}/${a.unitCode}（${a.taxBasis}），签约单价 ${signed} ${b.currency}/${b.unitCode}（${b.taxBasis}）`;
  const conflicts: string[] = [];
  if (a.currency !== b.currency) conflicts.push('币种不一致');
  if (a.taxBasis !== b.taxBasis) conflicts.push('税口径不一致');
  if (a.unitCode !== b.unitCode || b.unitCode !== obligation.data.unitCode) conflicts.push('计价单位不一致');
  if (conflicts.length) return { pending: `${label}：${basis}，${conflicts.join('、')}，金额无法直接比较。` };
  const quoteQuantity = quoteNumber(a.quantity), signedQuantity = quoteNumber(obligation.data.quantity);
  const quoteAmount = quoteQuantity !== null ? quoteLineAmount(quoteQuantity, quoted) : null;
  const signedAmount = signedQuantity !== null ? quoteLineAmount(signedQuantity, signed) : null;
  if (quoteAmount === null || signedAmount === null) return { pending: `${label}：${basis}，请核对数量与金额。` };
  const quotedCents = amountInCents(quoteAmount), signedCents = amountInCents(signedAmount);
  const delta = signedCents - quotedCents;
  return { different: delta !== 0n || signed !== quoted, text: `${label}：${basis}。报价金额 ${centsText(quotedCents)}，签约金额 ${centsText(signedCents)}，金额差额 ${centsText(delta)} ${a.currency}（签约减报价）。` };
}

export function compareContractQuote(context: BusinessRecord, visible: BusinessRecord[], counterpartId: unknown) {
  const candidates = contractCounterparts(context, visible);
  const otherType = context.type === 'Quote' ? '合同' : '报价';
  const customer = comparisonCustomers(context, visible);
  const origins = (items: BusinessRecord[]) => items.flatMap(item => comparisonCustomers(item, visible).origin || []);
  const statusName = (item: BusinessRecord) => {
    const status = visible.find(row => row.type === 'ControlledConcept' && row.id === item.data.currentStatus);
    return status ? title(status) : '状态未确认';
  };
  const label = (item: BusinessRecord) => `「${title(item)}」（${statusName(item)}）`;
  let other: BusinessRecord;
  if (counterpartId != null && counterpartId !== '') {
    const selected = candidates.find(item => item.id === counterpartId);
    if (!selected) throw Object.assign(new Error(`请重新选择同一客户下可查看的${otherType}。`), { status: 404 });
    other = selected;
  } else if (candidates.length === 1) other = candidates[0];
  else {
    const content = !customer.ids.length ? '无法确定当前单据的客户，请先核对单据上的客户或来源商机。'
      : candidates.length
      ? `请选择本次要核对的${otherType}：\n` + candidates.map(item => label(item)).join('\n')
      : `未找到与${label(context)}同一客户的可见${otherType}，无法比对。`;
    const summary = !customer.ids.length ? '当前单据尚未确定客户'
      : candidates.length ? `有 ${candidates.length} 份可选${otherType}，需先选定一份再比对` : `未找到同一客户的可见${otherType}`;
    return { content, summary, records: [context, ...candidates, ...origins([context, ...candidates])] };
  }

  const [quote, contract] = context.type === 'Quote' ? [context, other] : [other, context];
  const belongs = (value: unknown, id: string) => Array.isArray(value) ? value.includes(id) : value === id;
  const lines = visible.filter(item => item.type === 'QuoteLine' && belongs(item.data.quoteLineOf, quote.id));
  const obligations = visible.filter(item => item.type === 'ContractObligation' && belongs(item.data.obligationOf, contract.id));
  const records = [context, other, ...lines, ...obligations, ...origins([context, other])];
  const header = `本次核对 1 份报价、1 份合同：报价${label(quote)}，合同${label(contract)}。\n可见报价行 ${lines.length} 条，合同义务 ${obligations.length} 条。`;
  if (!lines.length || !obligations.length) {
    const missing = [!lines.length && '报价明细', !obligations.length && '合同义务'].filter(Boolean).join('和');
    return { content: header + `\n缺少可核对的${missing}，请核对单据明细后再比较。`, summary: `缺少${missing}，暂时无法逐项比对`, records };
  }

  const signed = quote.frozen && contract.frozen && statusName(quote) === '已批准' && statusName(contract) === '已生效';
  const pairs = new Map<string, string>();
  const prices = new Map<string, NonNullable<ReturnType<typeof signedPair>>>();
  if (signed) {
    const byId = new Map(visible.map(item => [item.id, item]));
    for (const obligation of obligations) {
      const pair = signedPair(obligation, contract, lines, byId);
      if (!pair) continue;
      const key = '\0' + pair.line.id;
      pairs.set(pair.line.id, key);
      pairs.set(obligation.id, key);
      prices.set(obligation.id, pair);
    }
  }
  const quoteGroups = rowsByName(lines, pairs), contractGroups = rowsByName(obligations, pairs);
  const names = [...new Set([...quoteGroups.keys(), ...contractGroups.keys()])].sort();
  const differences: string[] = [], pending: string[] = [], equalPrices: string[] = [];
  const compared = new Set<string>();
  for (const key of names) {
    const left = quoteGroups.get(key) || [], right = contractGroups.get(key) || [];
    const display = title(left[0] || right[0]);
    if (!key) {
      pending.push('明细未填写名称，无法对应报价行与合同义务。');
    } else if (!right.length || !left.length) {
      differences.push(`${left.length ? '合同未列' : '报价未列'}：${display}`);
    } else if (left.length > 1 || right.length > 1) {
      pending.push(`${display}：${pairs.has(left[0].id) ? '已关联' : '同名'}报价行 ${left.length} 条、合同义务 ${right.length} 条，需核对明细对应关系。`);
    } else {
      const missing = [];
      let comparable = false;
      for (const [field, fieldLabel] of fields) {
        const a = String(left[0].data[field] ?? '').trim(), b = String(right[0].data[field] ?? '').trim();
        if (!a && !b) continue;
        if (!a || !b) missing.push(fieldLabel + '（' + (!a ? '报价' : '合同') + '未填写）');
        else {
          comparable = true;
          compared.add(fieldLabel);
          if (a === b) continue;
          differences.push(`${fieldLabel}不一致：${display}（报价 ${a}，合同 ${b}）`);
        }
      }
      if (missing.length) pending.push(`${display}：${missing.join('、')}`);
      else if (!comparable) pending.push(`${display}：双方均未填写可核对的明细字段。`);
      if (signed) {
        const pair = prices.get(right[0].id);
        if (!pair) pending.push(`${display}：缺少此报价行可核对的签约单价依据。`);
        else {
          records.push(pair.price, pair.owner, pair.revision);
          const result = priceComparison(left[0], right[0], pair.price);
          if (result.pending) pending.push(result.pending);
          else if (result.text) (result.different ? differences : equalPrices).push(result.text);
        }
      }
    }
  }
  const sections = [header];
  if (!signed && [...lines, ...obligations].some(item => item.data.clauseText)) {
    sections.push('条款中的金额仅供比对单据文字。签约差额需在报价获批、合同签约生效后，从合同义务的「登记签约价格」关联报价行和签约原件，按登记的币种和税口径计算。');
  }
  if (differences.length) sections.push(`发现 ${differences.length} 项差异：\n` + differences.join('\n'));
  if (pending.length) sections.push('待核对：\n' + pending.join('\n'));
  if (equalPrices.length) sections.push('价格一致：\n' + equalPrices.join('\n'));
  if (!differences.length && !pending.length) {
    const covered = fields.map(([, label]) => label).filter(label => compared.has(label));
    sections.push(`已逐行核对双方均已填写的字段（${covered.join('、')}），相应内容一致。`);
  }
  return { content: sections.join('\n'), records,
    summary: `核对 ${lines.length} 条报价明细、${obligations.length} 项合同义务，发现 ${differences.length} 项差异、${pending.length} 项待核对` };
}
