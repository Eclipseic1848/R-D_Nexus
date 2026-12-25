type Input = Record<string, unknown>;

// 只修改本轮用户原话。已选资料、技能、业务范围及并发校验字段沿用原请求。
export function guidanceTarget(body: Input) {
  if (body.exportFormats) return;
  const revision = body.revision as Input | undefined;
  const source = revision?.instruction ? revision : body;
  const key = ['message', 'question', 'instruction'].find(name => typeof source[name] === 'string');
  if (!key) return;
  const original = source[key] as string;
  return (instructions: string[]) => {
    const text = [original, ...instructions].filter(Boolean).join('\n\n补充要求：');
    return source === body ? { ...body, [key]: text } : { ...body, revision: { ...source, [key]: text } };
  };
}
