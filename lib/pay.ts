/** Client-safe pay helpers (no SDK imports), shared by the server and the page. */
export type PayPeriod = "year" | "hour" | "month";

/** "$165k" / "$72/hr" / "$12,500/mo". */
export function formatPay(n: number, period: PayPeriod, currency = "USD"): string {
  const sym = currency === "USD" ? "$" : `${currency} `;
  if (period === "year") return n >= 1000 ? `${sym}${Math.round(n / 1000)}k` : `${sym}${n}`;
  if (period === "hour") return `${sym}${n}/hr`;
  return `${sym}${n.toLocaleString()}/mo`;
}

/** "$150k–$180k", or one amount when both ends are equal. */
export function formatPayRange(min: number, max: number, period: PayPeriod, currency = "USD"): string {
  return min === max ? formatPay(min, period, currency) : `${formatPay(min, period, currency)}–${formatPay(max, period, currency)}`;
}
