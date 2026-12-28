type Slide = { id: string; locator: string; text: string };
type Outline = { sourceId: string; titles: string[]; positions: { number: number; title: number }[] };
type Reference = { sourceId: string; quote: string; fields: string[] };

const shared = /^(?:(?:共用|共同|通用|统一)(?:条件|要求|说明|约束|规则|验收|条款)|(?:所有|全部|各|每一?)(?:项|条|个|种|套)?(?:需求|交付物|交付项|交付成果|产品线|线|服务包|业务模块|模块)|(?:各项|每项|全体)(?:均|都|须|应|需|必须))/u;
const except = /除.+外|仅(?:限|适用)|不适用|例外/u;
const background = /^(?:背景|举例|示例|竞品|参考案例|历史版本|已废止|已失效|作废)/u;
const measured = /实测|实绩|实证|已交付|试运行结果/u;
const funding = /预算|专项经费|费用分配|\d\s*(?:(?:万|亿|美)?元(?![件素])|[万亿](?![\p{L}\d]))/u;
const criterion = /验收(?:人|物|条件|标准|口径|要求)|验收[：:]|达标|不低于|不超过|至少|至多|[≥≤]|[0-9]\s*[%％]|应当|必须|需要|须|不得|保留|归档/u;
const staffing = /\d+\s*人(?!时|天|日|次|月|周|民币)/u;
const workload = /\d+\s*(?:人时|人天|人日|人周|工时|小时)/u;
const priced = /(?:单价|报价|成本|费率|总价)/u;
const heading = /^(?:验收(?:条件|口径|要求|标准|指标|物)|上线(?:条件|要求|口径|标准)|交付(?:内容|范围|要求|标准))$/u;
const marker = /^(?:[·•●-]\s*|\d+[、)）.．]\s*)/u;
function fields(text: string, direct: boolean) {
  if (measured.test(text)) return ['feasibility'];
  const estimates = [];
  if (direct && staffing.test(text)) estimates.push('people');
  if (direct && workload.test(text)) estimates.push('hours');
  if (direct && priced.test(text) && funding.test(text)) estimates.push('cost');
  if (estimates.length) return ['scope', ...estimates];
  if (funding.test(text)) return ['scope'];
  return criterion.test(text) || heading.test(text.split('\n')[0]) ? ['acceptanceCriteria'] : ['scope'];
}

// 沿用目录识别时的原始行号，数字、标题分属不同文本框时也能定位。末项不吸收页尾的共用说明。
function sections(outline: Outline, lines: string[]) {
  const covered = new Set<number>();
  const quotes = outline.positions.map(({ number, title }, i) => {
    const stop = outline.positions[i + 1]?.number ?? lines.length;
    let end = title;
    for (let j = title + 1; j < stop; j++) {
      const body = lines[j].trim();
      if (shared.test(body) || background.test(body) || /^(?:排除项|不在范围|明确不做|共用|附注|备注)/u.test(body)) break;
      if (!body && end > title) break;
      if (body) end = j;
    }
    for (let j = number; j <= end; j++) covered.add(j);
    const quote = lines.slice(title, end + 1).join('\n').trim().slice(lines[title].trim().lastIndexOf(outline.titles[i]));
    return quote.length >= 3 ? quote : lines.slice(number, end + 1).join('\n').trim();
  });
  return { quotes, covered };
}

// 只用本份目录里的名称和独占术语识别简称。两个项目共用的词不能据此分派指标。
function itemTerms(titles: string[], quotes: string[]) {
  return titles.map((name, index) => {
    const terms = new Set<string>();
    const own = (term: string) => quotes.every((q, i) => i === index || !q.includes(term));
    let alias = '';
    for (let i = 1; i <= name.length - 3; i++) {
      const suffix = name.slice(i);
      if (own(suffix) && quotes[index].slice(name.length).includes(suffix)) { alias = suffix; break; }
    }
    for (const line of quotes[index].split('\n')) {
      if (!/[·、/]/u.test(line)) continue;
      for (const term of line.split(/[·、/；，：]/u).map(t => t.trim())) {
        if (/^[\p{L}]{2,}$/u.test(term) && own(term)) terms.add(term);
      }
    }
    if (alias) terms.add(alias);
    return { alias, terms: [...terms] };
  });
}

// 只给完整、单一的幻灯片目录建立逐项依据。原句和位置全从当轮附件产生，模型不参与选择或截短。
export function slideEvidence(outline: Outline, slides: Slide[]) {
  if (slides.some(s => !/^第 \d+ 张幻灯片$/u.test(s.locator))) return;
  const source = slides.find(s => s.id === outline.sourceId);
  if (!source) return;
  const { titles } = outline;
  const { quotes, covered } = sections(outline, source.text.split(/\r?\n/u));
  const terms = itemTerms(titles, quotes);
  const linkedTerms = (text: string) => titles.filter((_, j) => terms[j].terms.some(term => text.includes(term)));
  const namedItems = (text: string) => {
    const names = titles.filter(name => text.includes(name));
    return names.filter(name => !names.some(longer => longer !== name && longer.includes(name)));
  };
  const index = new Map<string, Reference[]>();
  for (const [i, name] of titles.entries()) {
    const purpose = fields(quotes[i], true).filter(f => ['people', 'hours', 'cost'].includes(f));
    index.set(name, [{ sourceId: source.id, quote: quotes[i], fields: ['description', 'scope', ...purpose] }]);
  }
  for (const page of slides) {
    const lines = page.text.split(/\r?\n/u);
    const labels = lines.map(line => line.trim().replace(marker, ''));
    const addQuote = (title: string, quote: string, purpose?: string[]) => {
      if (quote.length >= 3) index.get(title)!.push({ sourceId: page.id, quote, fields: purpose ?? fields(quote, true) });
    };
    const cite = (title: string, start: number, end = start, purpose?: string[]) =>
      addQuote(title, lines.slice(start, end + 1).join('\n').trim(), purpose);
    // 单独占行的标题只支配后面的本段。不能越过另一标题、共同条款或举例继续取证。
    function blockEnd(start: number) {
      let end = start;
      for (let i = start + 1; i < labels.length && labels[i]; i++) {
        if (shared.test(labels[i]) || background.test(labels[i]) || except.test(labels[i])
            || titles.some(t => labels[i].includes(t)) || (page === source && covered.has(i))) break;
        end = i;
      }
      return end;
    }
    let through = -1, block = 0;
    let topic: string | undefined;
    for (const [i, label] of labels.entries()) {
      if (i <= through || !label || (page === source && covered.has(i))) { block = i + 1; continue; }
      if (background.test(label) || except.test(label)) {
        const omitted = shared.test(label) && /[：:，,]\s*除(.+?)外[，,]\s*均/u.exec(label)?.[1];
        if (omitted && titles.includes(omitted)) {
          for (const name of titles) if (name !== omitted) cite(name, i, i, fields(label, false));
        }
        block = i + 1;
        topic = undefined;
        continue;
      }
      if (shared.test(label)) {
        through = /(?:条件|要求|说明|规则|约束|条款)[：:]?$/u.test(label) ? blockEnd(i) : i;
        const purpose = fields(lines.slice(i, through + 1).join('\n'), false);
        for (const name of titles) cite(name, i, through, purpose);
        block = through + 1;
        topic = undefined;
        continue;
      }
      const explicit = namedItems(label);
      // 同一行可能列出多个不同对象的指标。独立带值的条款只归给自己的对象，实绩保留原来的上下文。
      const parts = label.split(/[、，,；;]/u).map(part => part.trim());
      if (explicit.length !== 1 && parts.length > 1 && parts.every(part => /\d\s*[%％]/u.test(part))
          && !funding.test(label) && !measured.test(label) && !measured.test(labels[block])) {
        for (const part of parts) {
          const owners = explicit.length ? namedItems(part) : linkedTerms(part);
          if (owners.length === 1) addQuote(owners[0], part, ['acceptanceCriteria']);
        }
        topic = undefined;
        continue;
      }
      const linked = explicit.length ? explicit : linkedTerms(label);
      const previous = labels[i - 1] ?? '';
      if (linked.length === 1) {
        const name = linked[0];
        topic = name;
        if (label.replace(/[：:]$/u, '') === name) {
          through = blockEnd(i);
          if (through > i) cite(name, i, through);
          continue;
        }
        // 简称只关联有明确条件或数据的句子。历史实测连同原来的语境引用，避免变成新的验收承诺。
        const valueAbove = /^[≥≤<>]\s*\d+(?:[.]\d+)?%?$/u.test(previous);
        const { alias } = terms[titles.indexOf(name)];
        const named = explicit.length || (alias && label.startsWith(alias));
        if (!explicit.length && (funding.test(label) || !(criterion.test(label) || valueAbove || (named && staffing.test(label))))) continue;
        const from = valueAbove ? i - 1 : measured.test(labels[block]) ? block : i;
        cite(name, from, i);
        block = i + 1;
      } else if (linked.length > 1) {
        // 只有明确并列的共同条款才能分派给多个主项。
        if (explicit.length && /均须|均需|均应|共同|都要/u.test(label)) {
          for (const name of explicit) cite(name, i);
        } else if (explicit.length && /\d+\s*[项个类][：:]?$/u.test(previous)
          && explicit.join('、') === label) {
          for (const name of explicit) cite(name, i - 1, i, ['scope']);
        }
        topic = undefined;
      } else if (topic && heading.test(label)) {
        through = blockEnd(i);
        if (through > i) cite(topic, i, through, ['acceptanceCriteria']);
        topic = undefined;
      } else {
        topic = undefined;
      }
    }
  }
  return index;
}
