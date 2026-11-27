import { get, put } from './db.js';
import { DEFAULT_CURRENCIES } from './currency.js';
export const DEFAULT_SETTINGS = {
  currencies: DEFAULT_CURRENCIES,
  store: { name: 'متجر فادي', phone: '', address: '' },
  maxDiscount: { admin: 100, sales: 10 }
};
export async function getSettings() {
  const saved = (await get('settings', 'main'))?.value;
  const defaults = structuredClone(DEFAULT_SETTINGS);
  if (!saved || typeof saved !== 'object') return defaults;
  const incoming = Array.isArray(saved.currencies) ? saved.currencies : [];
  const byCode = new Map();
  for (const item of incoming) {
    if (!item || typeof item !== 'object') continue;
    const code = String(item?.code || '').toUpperCase();
    const rate = Number(item?.rate);
    const decimals = Number(item?.decimals);
    if (!/^[A-Z]{3,5}$/.test(code) || !Number.isFinite(rate) || rate <= 0 ||
      !Number.isInteger(decimals) || decimals < 0 || decimals > 4 ||
      typeof item.name !== 'string' || typeof item.symbol !== 'string' || byCode.has(code)) continue;
    byCode.set(code, { ...item, code, rate, decimals, enabled: item.enabled !== false });
  }
  const currencies = DEFAULT_CURRENCIES.map(item => ({ ...item, ...(byCode.get(item.code) || {}) }));
  for (const [code, item] of byCode) if (!DEFAULT_CURRENCIES.some(currency => currency.code === code)) currencies.push(item);
  const base = currencies.find(item => item.code === 'AED');
  base.rate = 1;
  base.enabled = true;
  const store = saved.store && typeof saved.store === 'object' ? saved.store : {};
  const maxDiscount = saved.maxDiscount && typeof saved.maxDiscount === 'object' ? saved.maxDiscount : {};
  const savedStoreName = typeof store.name === 'string' ? store.name.trim() : '';
  const percentage = (value, fallback) => Number.isFinite(Number(value)) ? Math.min(100, Math.max(0, Number(value))) : fallback;
  const image = value => typeof value === 'string' && value.startsWith('data:image/jpeg;base64,') ? value : '';
  return {
    ...defaults,
    ...saved,
    currencies,
    store: {
      name: !savedStoreName || savedStoreName === 'متجر رِفد' ? defaults.store.name : savedStoreName,
      phone: typeof store.phone === 'string' ? store.phone : '',
      address: typeof store.address === 'string' ? store.address : '',
      logoDataUrl: image(store.logoDataUrl)
    },
    maxDiscount: {
      admin: percentage(maxDiscount.admin, defaults.maxDiscount.admin),
      sales: percentage(maxDiscount.sales, defaults.maxDiscount.sales)
    }
  };
}
export async function saveSettings(value) { await put('settings', { id: 'main', value }); return value; }
