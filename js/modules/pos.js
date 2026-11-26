import { all, transaction } from './db.js';
import { fromBaseMinor, toBaseMinor } from './currency.js';
export async function makeSale({ cart, currency, paymentMethod, paymentReference = '', receivedMinor, user, customerPhone = '', discountBaseMinor = 0 }) {
  if (!cart.length) throw new Error('السلة فارغة.');
  if (!['cash', 'bank', 'bankak'].includes(paymentMethod)) throw new Error('طريقة الدفع غير صحيحة.');
  if (paymentMethod !== 'cash' && !paymentReference.trim()) throw new Error('رقم العملية مطلوب للدفع البنكي أو بنكك.');
  for (const line of cart) {
    if (!line.product?.id || !Number.isInteger(line.quantity) || line.quantity < 1) throw new Error('تحتوي السلة على صنف أو كمية غير صالحة.');
    if (!Number.isFinite(line.discountPercent || 0) || (line.discountPercent || 0) < 0 || (line.discountPercent || 0) > 100) throw new Error('خصم السطر يجب أن يكون بين 0 و100%.');
  }
  const subtotalBaseMinor = cart.reduce((sum, line) => sum + (line.variant?.priceBaseMinor ?? line.product.priceBaseMinor) * line.quantity, 0);
  const lineDiscountBaseMinor = cart.reduce((sum, line) => sum + Math.round((line.variant?.priceBaseMinor ?? line.product.priceBaseMinor) * line.quantity * (line.discountPercent || 0) / 100), 0);
  if (!Number.isInteger(discountBaseMinor) || discountBaseMinor < 0 || discountBaseMinor > subtotalBaseMinor - lineDiscountBaseMinor) throw new Error('قيمة الخصم غير صالحة.');
  const totalDiscountBaseMinor = discountBaseMinor + lineDiscountBaseMinor;
  const totalBaseMinor = subtotalBaseMinor - totalDiscountBaseMinor;
  const totalMinor = fromBaseMinor(totalBaseMinor, currency);
  if (!Number.isInteger(receivedMinor) || receivedMinor < totalMinor) throw new Error('المبلغ المستلم أقل من إجمالي الفاتورة.');
  const changeMinor = receivedMinor - totalMinor;
  const invoiceId = crypto.randomUUID();
  const now = new Date().toISOString();
  const invoice = {
    id: invoiceId,
    number: `R-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${invoiceId.slice(0, 5).toUpperCase()}`,
    createdAt: now,
    user: user.username,
    userName: user.displayName,
    customerPhone,
    currency: { code: currency.code, symbol: currency.symbol, decimals: currency.decimals, rate: currency.rate },
    exchangeRate: currency.rate,
    subtotalBaseMinor,
    discountBaseMinor: totalDiscountBaseMinor,
    totalBaseMinor,
    totalMinor,
    receivedMinor,
    changeMinor,
    paymentMethod,
    paymentReference: paymentReference.trim(),
    items: cart.map(({ product, variant, quantity, discountPercent = 0 }) => {
      const unitPriceBaseMinor = variant?.priceBaseMinor ?? product.priceBaseMinor;
      const grossBaseMinor = unitPriceBaseMinor * quantity;
      const itemDiscountBaseMinor = Math.round(grossBaseMinor * discountPercent / 100);
      return {
      productId: product.id,
      name: variant ? `${product.name} — ${variant.name}` : product.name,
      productName: product.name,
      variantName: variant?.name || '',
      variantBarcode: variant?.barcode || '',
      barcode: variant?.barcode || product.barcode,
      quantity,
      unitPriceBaseMinor,
      costBaseMinor: product.purchaseBaseMinor || 0,
      lineTotalBaseMinor: grossBaseMinor - itemDiscountBaseMinor,
      discountBaseMinor: itemDiscountBaseMinor,
      discountPercent
      };
    })
  };
  let stockError = '';
  try {
  await transaction(['products', 'invoices', 'movements', 'cashTransactions'], stores => {
    stores.invoices.put(invoice);
    stores.cashTransactions.put({
      id: crypto.randomUUID(), invoiceId, createdAt: now, currency: currency.code,
      amountMinor: totalMinor, amountBaseMinor: totalBaseMinor, method: paymentMethod,
      reference: paymentReference.trim(), user: user.username, type: 'sale', rate: currency.rate
    });
    const grouped = new Map();
    for (const line of cart) {
      if (!grouped.has(line.product.id)) grouped.set(line.product.id, []);
      grouped.get(line.product.id).push(line);
    }
    for (const [productId, lines] of grouped) {
      const request = stores.products.get(productId);
      request.onsuccess = () => {
        const latest = request.result;
        const variantQuantities = new Map();
        const simpleQuantity = lines.filter(line => !line.variant).reduce((sum, line) => sum + line.quantity, 0);
        for (const line of lines.filter(item => item.variant)) {
          const barcode = line.variant.barcode;
          variantQuantities.set(barcode, (variantQuantities.get(barcode) || 0) + line.quantity);
        }
        if (!latest || latest.stock < simpleQuantity + [...variantQuantities.values()].reduce((sum, quantity) => sum + quantity, 0)) {
          stockError = 'تغير المخزون أثناء البيع؛ حدّث السلة وحاول مجدداً.';
          stores.products.transaction.abort();
          return;
        }
        if ((latest.variants?.length && simpleQuantity > 0) || (!latest.variants?.length && variantQuantities.size > 0)) {
          stockError = 'تغيرت بيانات متغيرات المنتج أثناء البيع؛ حدّث السلة وحاول مجدداً.';
          stores.products.transaction.abort();
          return;
        }
        for (const [barcode, quantity] of variantQuantities) {
          const variant = (latest.variants || []).find(item => item.barcode === barcode);
          if (!variant || variant.stock < quantity) {
            stockError = 'لم تعد الكمية المطلوبة من أحد المتغيرات متاحة.';
            stores.products.transaction.abort();
            return;
          }
          variant.stock -= quantity;
        }
        latest.stock -= simpleQuantity + [...variantQuantities.values()].reduce((sum, quantity) => sum + quantity, 0);
        latest.updatedAt = now;
        stores.products.put(latest);
        for (const line of lines) {
          stores.movements.put({
            id: crypto.randomUUID(), productId: latest.id,
            productName: line.variant ? `${latest.name} — ${line.variant.name}` : latest.name,
            quantity: -line.quantity, type: 'sale', reference: invoice.number, createdAt: now,
            user: user.username
          });
        }
      };
    }
  });
  } catch (error) {
    if (stockError) throw new Error(stockError);
    throw error;
  }
  return invoice;
}
export async function listInvoices() { return (await all('invoices')).sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
export function invoiceProfitBase(invoice) {
  const cost = invoice.items.reduce((sum, item) => sum + item.costBaseMinor * item.quantity, 0);
  return invoice.totalBaseMinor - cost;
}
