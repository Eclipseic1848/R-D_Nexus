function decimal(number: number) {
  const [mantissa, exponent = '0'] = number.toString().split('e');
  const [integer, fraction = ''] = mantissa.split('.');
  return { coefficient: BigInt(integer + fraction), places: fraction.length - Number(exponent) };
}

// 逐笔按十进制四舍五入到分，再汇总。
export function amountInCents(amount: number, factor = 1) {
  const left = decimal(amount), right = decimal(factor);
  const places = left.places + right.places - 2;
  const product = left.coefficient * right.coefficient;
  if (places <= 0) return product * 10n ** BigInt(-places);
  const divisor = 10n ** BigInt(places);
  return (product + divisor / 2n) / divisor;
}

export function quoteNumber(value: unknown) {
  if (typeof value === 'string' && /^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) value = Number(value);
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function quoteLineAmount(quantity: number | string, unitPrice: number | string) {
  const units = quoteNumber(quantity), price = quoteNumber(unitPrice);
  if (units == null || units <= 0 || price == null) return null;
  const cents = amountInCents(units, price);
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const amount = Number(cents) / 100;
  return amountInCents(amount) === cents ? amount : null;
}
