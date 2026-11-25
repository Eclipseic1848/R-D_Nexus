const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 });
const percentage = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 4 });

export function formatIndicatorValue(value, unit, delta = false) {
  const sign = delta && value > 0 ? '+' : '';
  if (unit === 'ratio' || unit === '%') {
    const points = unit === 'ratio' ? value * 100 : value;
    if (delta) return `${sign}${number.format(points)} 个百分点`;
    return percentage.format(unit === 'ratio' ? value : value / 100);
  }
  return `${sign}${number.format(value)}${unit ? ` ${unit}` : ''}`;
}
