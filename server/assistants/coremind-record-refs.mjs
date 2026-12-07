// 平台生成的 Task、Risk UUID 在 CoreMind 2.2 工具结果中会被当成 sk- 凭据。
// 只转换独立的这两类记录编号，凭据、业务编码和其他类型沿用原值。
const uuid = '([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})';
const bounded = prefix => new RegExp('(?<![A-Za-z0-9_-])' + prefix + uuid + '(?![A-Za-z0-9_-])', 'gu');
const businessId = bounded('(Task|Risk)-');
const modelId = bounded('rdref_(Task|Risk)_');

export const toModelRefText = text => text.replace(businessId, 'rdref_$1_$2');
export const fromModelRefText = text => text.replace(modelId, '$1-$2');

export function mapJsonRefs(value, translate) {
  if (typeof value === 'string') return translate(value);
  if (Array.isArray(value)) return value.map(item => mapJsonRefs(item, translate));
  if (value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [translate(key), mapJsonRefs(item, translate)]));
  }
  return value;
}
