// Credits and multipliers have six fractional digits. Stored units are non-negative
// signed BIGINTs, so the largest value is 9223372036854.775807.
export const MAX_UNITS = 9223372036854775807n;
const SCALE = 1000000n;

export function parseUnits(value: string): bigint {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value)) throw new Error('Invalid fixed-point value');
  const [whole, fraction = ''] = value.split('.');
  const units = BigInt(whole) * SCALE + BigInt(fraction.padEnd(6, '0'));
  if (units > MAX_UNITS) throw new Error('Fixed-point overflow');
  return units;
}

export function formatUnits(units: bigint): string {
  if (units < 0n || units > MAX_UNITS) throw new Error('Fixed-point overflow');
  const fraction = (units % SCALE).toString().padStart(6, '0').replace(/0+$/, '');
  return `${units / SCALE}${fraction ? `.${fraction}` : ''}`;
}

export function formatSignedUnits(units: bigint): string {
  if (units < -MAX_UNITS - 1n || units > MAX_UNITS) throw new Error('Fixed-point overflow');
  if (units >= 0n) return formatUnits(units);
  const magnitude = -units;
  const fraction = (magnitude % SCALE).toString().padStart(6, '0').replace(/0+$/, '');
  return `-${magnitude / SCALE}${fraction ? `.${fraction}` : ''}`;
}

export function tokenCharge(input: bigint, output: bigint, multiplier: bigint): bigint {
  if (input < 0n || output < 0n || multiplier < 0n || input > MAX_UNITS || output > MAX_UNITS || multiplier > MAX_UNITS) throw new Error('Invalid charge');
  const tokens = input + output;
  const charge = tokens * multiplier;
  if (tokens > MAX_UNITS || charge > MAX_UNITS) throw new Error('Charge overflow');
  return charge;
}
