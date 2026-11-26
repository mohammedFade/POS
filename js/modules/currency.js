export const DEFAULT_CURRENCIES = [
  { code: 'AED', name: 'الدرهم الإماراتي', symbol: 'د.إ', decimals: 2, rate: 1, enabled: true },
  { code: 'USD', name: 'الدولار الأمريكي', symbol: '$', decimals: 2, rate: 3.6725, enabled: true },
  { code: 'SDG', name: 'الجنيه السوداني', symbol: 'ج.س', decimals: 2, rate: 0.00612, enabled: true }
];
export function roundMinor(value) { return Math.round(Number(value) + Number.EPSILON); }
export function parseMinor(value, decimals = 2) {
  const amount = Number(String(value).replace(/,/g, '').trim());
  if (!Number.isFinite(amount) || amount < 0) throw new Error('أدخل مبلغاً صحيحاً غير سالب.');
  return roundMinor(amount * (10 ** decimals));
}
export function fromBaseMinor(baseMinor, currency) {
  if (!currency || !(currency.rate > 0)) throw new Error('سعر الصرف غير صالح.');
  return roundMinor(baseMinor * (10 ** currency.decimals) / (100 * currency.rate));
}
export function toBaseMinor(amountMinor, currency) {
  if (!currency || !(currency.rate > 0)) throw new Error('سعر الصرف غير صالح.');
  return roundMinor(amountMinor * 100 * currency.rate / (10 ** currency.decimals));
}
export function formatMinor(minor, currency, options = {}) {
  const value = Number(minor || 0) / (10 ** (currency?.decimals ?? 2));
  const formatted = new Intl.NumberFormat('ar', {
    minimumFractionDigits: currency?.decimals ?? 2,
    maximumFractionDigits: currency?.decimals ?? 2
  }).format(value);
  const symbol = String(currency?.symbol || currency?.code || '')
    .replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  return options.withCode === false ? formatted : `${formatted} ${symbol}`;
}
export function formatBaseAs(baseMinor, currency) { return formatMinor(fromBaseMinor(baseMinor, currency), currency); }
export function currencyByCode(currencies, code) { return currencies.find(item => item.code === code) || currencies[0]; }
export function convertInputToBase(value, currency) { return toBaseMinor(parseMinor(value, currency.decimals), currency); }
