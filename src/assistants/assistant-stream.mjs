const interrupted = '答复中断，请查看会话记录后重试。';
const invalidEvent = '收到的助手答复格式异常，请重试。';

function parseEvent(frame) {
  let name = '';
  const lines = [];
  for (const line of frame.split('\n')) {
    const separator = line.indexOf(':');
    if (separator < 1) continue;
    const field = line.slice(0, separator);
    const content = line.slice(separator + 1).replace(/^ /, '');
    if (field === 'event') name = content;
    if (field === 'data') lines.push(content);
  }
  if (!['status', 'step', 'delta', 'reset', 'result', 'error'].includes(name)) return;
  try {
    return { name, data: JSON.parse(lines.join('\n')) };
  } catch {
    throw new Error(invalidEvent);
  }
}

export async function readAssistantStream(body, { onStatus, onStep, onDelta, onReset, signal }) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let endedWithCR = false;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      signal?.throwIfAborted();
      let chunk;
      try {
        chunk = await reader.read();
      } catch {
        signal?.throwIfAborted();
        throw Object.assign(new Error(interrupted), { code: 'assistant-stream-interrupted' });
      }
      signal?.throwIfAborted();
      if (chunk.done) throw Object.assign(new Error(interrupted), { code: 'assistant-stream-interrupted' });
      let text = decoder.decode(chunk.value, { stream: true });
      if (!text) continue;
      if (endedWithCR && text.startsWith('\n')) text = text.slice(1);
      endedWithCR = text.endsWith('\r');
      buffer += text.replace(/\r\n?/g, '\n');
      let end;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const event = parseEvent(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (!event) continue;
        const { name, data } = event;
        if (name === 'error') {
          throw Object.assign(new Error(data?.message || '助手暂时无法回复，请重试。'), { status: data?.status, details: data?.details });
        }
        if (name === 'result' && data && Object.hasOwn(data, 'value')) return data.value;
        if (name === 'status' && typeof data?.message === 'string') onStatus?.(data.message, data.at, data.stepId);
        else if (name === 'step' && Number.isInteger(data?.stepId) && typeof data.message === 'string' && data.details) onStep?.(data);
        else if (name === 'delta' && typeof data?.text === 'string') onDelta?.(data.text);
        else if (name === 'reset') onReset?.(data?.withdrawDetails === true);
        else throw new Error(invalidEvent);
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
