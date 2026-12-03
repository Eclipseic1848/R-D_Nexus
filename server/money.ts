type Decimal = { coefficient: bigint; places: number };
type DecimalValue = number | Decimal;

function decimal(number: DecimalValue): Decimal {
  if (typeof number !== 'number') return number;
  const [mantissa, exponent = '0'] = number.toString().split('e');
  const [integer, fraction = ''] = mantissa.split('.');
  return { coefficient: BigInt(integer + fraction), places: fraction.length - Number(exponent) };
}

export function decimalSum(values: DecimalValue[]): Decimal {
  const terms = values.map(decimal);
  const places = terms.reduce((maximum, term) => Math.max(maximum, term.places), 0);
  const coefficient = terms.reduce((sum, term) => sum + term.coefficient * 10n ** BigInt(places - term.places), 0n);
  return { coefficient, places };
}

export function decimalProduct(amount: DecimalValue, factor: number): Decimal {
  const left = decimal(amount), right = decimal(factor);
  return { coefficient: left.coefficient * right.coefficient, places: left.places + right.places };
}

export function decimalNumber({ coefficient, places }: Decimal): number {
  return Number(`${coefficient}e${-places}`);
}

// 逐笔按十进制四舍五入到分，再汇总。
export function amountInCents(amount: DecimalValue, factor = 1) {
  const { coefficient, places } = decimalProduct(amount, factor);
  if (places <= 2) return coefficient * 10n ** BigInt(2 - places);
  const divisor = 10n ** BigInt(places - 2);
  const half = divisor / 2n;
  // 负值在半分处同样向绝对值较大的方向取整。
  return (coefficient + (coefficient < 0n ? -half : half)) / divisor;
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
