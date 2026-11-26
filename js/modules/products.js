import { all, get, put, remove } from './db.js';
export async function listProducts() { return (await all('products')).sort((a, b) => a.name.localeCompare(b.name, 'ar')); }
export async function saveProduct(product) {
  if (!product.name?.trim()) throw new Error('اسم المنتج مطلوب.');
  if (!Number.isInteger(product.priceBaseMinor) || product.priceBaseMinor < 0) throw new Error('سعر البيع غير صالح.');
  if (!Number.isInteger(product.purchaseBaseMinor) || product.purchaseBaseMinor < 0) throw new Error('سعر الشراء غير صالح.');
  if (!Number.isFinite(product.profitPercent) || product.profitPercent < 0 || product.profitPercent > 10000) throw new Error('نسبة الربح يجب أن تكون بين 0 و10000%.');
  if (product.priceBaseMinor < product.purchaseBaseMinor) throw new Error('سعر البيع لا يمكن أن يقل عن سعر الشراء عند استخدام نسبة ربح.');
  if (!Number.isInteger(product.stock) || product.stock < 0) throw new Error('الكمية يجب أن تكون عدداً صحيحاً غير سالب.');
  const existing = (await all('products')).filter(item => item.id !== product.id);
  const barcodes = new Set(existing.flatMap(item => [item.barcode, ...(item.variants || []).map(variant => variant.barcode)]).filter(Boolean));
  const barcode = String(product.barcode || '').trim();
  if (barcode && barcodes.has(barcode)) throw new Error('الباركود مستخدم في منتج أو متغير آخر.');
  const variantsBarcodeUsed = new Set();
  const variants = (product.variants || []).map(variant => {
    const name = String(variant.name || '').trim();
    const variantBarcode = String(variant.barcode || '').trim();
    const stock = Number(variant.stock);
    if (!name || !variantBarcode || !Number.isInteger(stock) || stock < 0) throw new Error('أكمل اسم وباركود وكمية صحيحة لكل متغير.');
    if (barcodes.has(variantBarcode) || variantBarcode === barcode || variantsBarcodeUsed.has(variantBarcode)) throw new Error('باركود المتغير مستخدم مسبقاً.');
    const priceBaseMinor = variant.priceBaseMinor === '' || variant.priceBaseMinor == null ? null : Number(variant.priceBaseMinor);
    if (priceBaseMinor != null && (!Number.isInteger(priceBaseMinor) || priceBaseMinor < product.purchaseBaseMinor)) {
      throw new Error('سعر المتغير لا يمكن أن يقل عن سعر الشراء.');
    }
    variantsBarcodeUsed.add(variantBarcode);
    return { ...variant, name, barcode: variantBarcode, stock, priceBaseMinor };
  });
  const saved = {
    ...product,
    barcode,
    variants,
    stock: variants.length ? variants.reduce((sum, variant) => sum + variant.stock, 0) : product.stock,
    name: product.name.trim(),
    updatedAt: new Date().toISOString()
  };
  await put('products', saved);
  return saved;
}
export async function deleteProduct(id) { return remove('products', id); }
export async function findProduct(id) { return get('products', id); }
export function lowStock(products) { return products.filter(product => product.stock <= Number(product.minStock || 0)); }
export function generateBarcode() { return `REF${Date.now().toString().slice(-9)}`; }
