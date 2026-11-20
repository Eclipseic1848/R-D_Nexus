const localDuration = /^(?:(\d+)年)?(?:(\d+)个?月)?(?:(\d+)天)?(?:(\d+)小时)?(?:(\d+)分钟)?(?:(\d+(?:\.\d+)?)秒)?$/u;
const storedDuration = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/u;
const chineseUnits = ['年', '个月', '天', '小时', '分钟', '秒'];
const isoUnits = ['Y', 'M', 'D', 'H', 'M', 'S'];

export function formatQuoteDuration(value: string) {
  const match = storedDuration.exec(value);
  return match ? match.slice(1).map((part, index) => part ? part + chineseUnits[index] : '').join('') : value;
}

export function parseQuoteDuration(value: string) {
  const text = value.replace(/\s+/gu, '');
  if (!text) return '';
  const match = localDuration.exec(text);
  if (!match) return null;
  const parts = match.slice(1).map((part, index) => part ? part + isoUnits[index] : '');
  const date = parts.slice(0, 3).join(''), time = parts.slice(3).join('');
  return `P${date}${time ? `T${time}` : ''}`;
}
