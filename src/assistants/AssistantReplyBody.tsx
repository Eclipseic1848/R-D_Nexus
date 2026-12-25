import './assistant-reply-body.css';

type Block = { type: 'paragraph' | 'heading' | 'code'; text: string }
  | { type: 'bullet' | 'number'; items: { text: string; number?: number }[] };

const sentences = new Intl.Segmenter('zh-CN', { granularity: 'sentence' });

function paragraphs(text: string) {
  if (text.length < 150 || text.includes('\n')) return [text];
  const parts = [];
  let start = 0;
  for (const { index } of sentences.segment(text)) {
    if (index - start < 88 || text.length - index < 36) continue;
    parts.push(text.slice(start, index).trim());
    start = index;
  }
  parts.push(text.slice(start).trim());
  return parts;
}

function inlineNumberedList(line: string) {
  const markers = [...line.matchAll(/\x60[^\x60]*\x60|(?<![\w./-])(?:[（(]([1-9]\d?)[）)][ \t]*|([1-9]\d?)(?:[.)．][ \t]+|[）、][ \t]*))(?=\S)/gu)]
    .filter(marker => marker[1] || marker[2]);
  if (markers.length < 2 || !markers.every((marker, index) => Number(marker[1] || marker[2]) === index + 1)) return;
  const items = markers.map((marker, index) => ({
    number: index + 1,
    text: line.slice(marker.index + marker[0].length, markers[index + 1]?.index).trim(),
  }));
  if (items.some(item => !item.text)) return;
  return { introduction: line.slice(0, markers[0].index).trim(), items };
}

function replyBlocks(text: string, streaming: boolean) {
  const blocks: Block[] = [];
  let pending: string[] = [];
  let fenced = false;
  let list: Extract<Block, { items: unknown }> | undefined;
  function flush() {
    const content = pending.join('\n');
    if (fenced) blocks.push({ type: 'code', text: content });
    else if (content.trim()) {
      for (const part of paragraphs(content.trim())) blocks.push({ type: 'paragraph', text: part });
    }
    pending = [];
    list = undefined;
  }
  const lines = text.replace(/\r\n?/gu, '\n').split('\n');
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    // 标题、列表的标记可能单独到达，等内容出现再显示这一行。
    if (streaming && !fenced && index === lines.length - 1 &&
      /^(?:#{1,6}|[-+*•·]|\*\*|\x60{1,2}|\d{1,3}[.．、）)])$/u.test(line)) break;
    if (/^\x60{3}[\w+-]*$/u.test(line)) {
      flush();
      fenced = !fenced;
    } else if (fenced) {
      pending.push(raw);
    } else if (!line) {
      flush();
    } else {
      const heading = /^(?:#{1,6}\s+(.+)|\*\*([^*]{2,30})\*\*)$/u.exec(line);
      const ordered = /^(?:[（(](\d{1,3})[）)]\s*|(\d{1,3})(?:[.)．]\s+|[）、]\s*))(.+)$/u.exec(line);
      const bullet = /^(?:[-+*]\s+|[•·]\s*)(.+)$/u.exec(line);
      const inlineList = !heading && !bullet && inlineNumberedList(line);
      if (heading) {
        flush();
        blocks.push({ type: 'heading', text: heading[1] || heading[2] });
      } else if (inlineList) {
        if (inlineList.introduction) pending.push(inlineList.introduction);
        flush();
        blocks.push({ type: 'number', items: inlineList.items });
      } else if (ordered || bullet) {
        const type = ordered ? 'number' : 'bullet';
        if (list?.type !== type) {
          flush();
          list = { type, items: [] };
          blocks.push(list);
        }
        list.items.push(ordered ? { text: ordered[3], number: Number(ordered[1] || ordered[2]) } : { text: bullet![1] });
      } else {
        list = undefined;
        pending.push(raw);
      }
    }
  }
  flush();
  return blocks;
}

function inline(text: string) {
  return text.split(/(\*\*[^*\n]+\*\*|\x60[^\x60\n]+\x60)/gu).map((part, index) => {
    if (index % 2 === 0) return part;
    return part.startsWith('**') ? <strong key={index}>{part.slice(2, -2)}</strong> : <code key={index}>{part.slice(1, -1)}</code>;
  });
}

export default function AssistantReplyBody({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return <div className="assistant-reply-body">
    {replyBlocks(text, streaming).map((block, index) => {
      switch (block.type) {
        case 'heading': return <h3 key={index}>{inline(block.text)}</h3>;
        case 'paragraph': return <p key={index}>{inline(block.text)}</p>;
        case 'code': return <pre key={index}><code>{block.text}</code></pre>;
        case 'number': return <ol key={index}>{block.items.map((item, i) => <li key={i} value={item.number}>{inline(item.text)}</li>)}</ol>;
        case 'bullet': return <ul key={index}>{block.items.map((item, i) => <li key={i}>{inline(item.text)}</li>)}</ul>;
      }
    })}
  </div>;
}
