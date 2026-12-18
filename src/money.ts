export interface Currency {
  /** Digits after the point: USD 2, JPY 0, KWD 3. */
  decimals: number;
  /** USD for one whole unit of the currency, as a decimal string. */
  usdRate: string;
}

const RATE = /^(\d{1,9})(?:\.(\d{1,12}))?$/;

export function isRate(value: unknown): value is string {
  return typeof value === "string" && RATE.test(value) && /[1-9]/.test(value);
}

/** Converts minor units of a currency to whole US cents. A fraction of a cent is dropped. */
export function toUsdCents(amountMinor: number, currency: Currency): bigint {
  const [, whole = "", fraction = ""] = RATE.exec(currency.usdRate) ?? [];
  const rate = BigInt(whole + fraction);
  const scale = 10n ** BigInt(fraction.length + currency.decimals);
  return (BigInt(amountMinor) * rate * 100n) / scale;
}
