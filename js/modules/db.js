const DB_NAME = 'refd-retail';
const DB_VERSION = 3;
const STORES = ['products', 'invoices', 'expenses', 'users', 'settings', 'audit', 'fxHistory', 'movements', 'cashTransactions'];
const LEGACY_SDG_PER_AED = 163.3;

let connection;
export function openDB() {
  if (connection) return connection;
  connection = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('هذا المتصفح لا يدعم التخزين المحلي المطلوب.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = event => {
      const db = request.result;
      const transaction = request.transaction;
      const isLegacyDatabase = event.oldVersion === 1;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
      }
      if (isLegacyDatabase) migrateLegacyCurrency(transaction);
      else if (event.oldVersion === 2) normalizeVariantStocks(transaction);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('تعذر فتح قاعدة البيانات.'));
  });
  return connection;
}

function normalizeVariantStocks(transaction) {
  const request = transaction.objectStore('products').openCursor();
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    const product = cursor.value;
    if (product.variants?.length) {
      product.stock = product.variants.reduce((sum, variant) => sum + Number(variant.stock || 0), 0);
      cursor.update(product);
    }
    cursor.continue();
  };
}

function migrateLegacyCurrency(transaction) {
  const settingsRequest = transaction.objectStore('settings').get('main');
  settingsRequest.onsuccess = () => {
    const savedCurrencies = settingsRequest.result?.value?.currencies || [];
    const legacySdgPerAed = savedCurrencies.find(item => item.code === 'AED')?.rate || LEGACY_SDG_PER_AED;
    const scale = value => Math.round(Number(value || 0) / legacySdgPerAed);
    const convertRate = value => Math.round(Number(value || 1) / legacySdgPerAed * 10000) / 10000;
    const migrate = (storeName, update) => {
      const request = transaction.objectStore(storeName).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const record = cursor.value;
        update(record);
        cursor.update(record);
        cursor.continue();
      };
    };
    migrate('products', product => {
      product.priceBaseMinor = scale(product.priceSdgMinor);
      product.purchaseBaseMinor = scale(product.purchaseSdgMinor);
      delete product.priceSdgMinor;
      delete product.purchaseSdgMinor;
      product.profitPercent ??= product.purchaseBaseMinor ? Math.max(0, Math.round((product.priceBaseMinor / product.purchaseBaseMinor - 1) * 10000) / 100) : 0;
      if (product.variants?.length) product.stock = product.variants.reduce((sum, variant) => sum + Number(variant.stock || 0), 0);
    });
    migrate('invoices', invoice => {
      const legacyInvoiceRate = invoice.exchangeRate;
      for (const key of ['subtotalBaseMinor', 'discountBaseMinor', 'totalBaseMinor']) invoice[key] = scale(invoice[key]);
      invoice.exchangeRate = convertRate(legacyInvoiceRate);
      if (invoice.currency) invoice.currency.rate = convertRate(invoice.currency.rate || legacyInvoiceRate);
      for (const item of invoice.items || []) {
        item.unitPriceBaseMinor = scale(item.unitPriceBaseMinor);
        item.costBaseMinor = scale(item.costBaseMinor);
        item.lineTotalBaseMinor = scale(item.lineTotalBaseMinor);
      }
    });
    migrate('expenses', expense => { expense.amountBaseMinor = scale(expense.amountBaseMinor ?? expense.amountMinor); });
    migrate('cashTransactions', row => {
      row.amountBaseMinor = scale(row.amountBaseMinor);
      row.rate = convertRate(row.rate);
    });
    migrate('settings', record => {
      const value = record.value;
      if (record.id !== 'main' || !value?.currencies) return;
      value.currencies = value.currencies.map(item => ({
        ...item,
        rate: item.code === 'AED' ? 1 : convertRate(item.rate)
      })).sort((a, b) => (a.code === 'AED' ? -1 : b.code === 'AED' ? 1 : 0));
    });
    migrate('fxHistory', row => {
      row.oldRate = convertRate(row.oldRate);
      row.newRate = convertRate(row.newRate);
    });
  };
}

function upgradeLegacyBackup(data) {
  const savedCurrencies = data.settings?.find(record => record.id === 'main')?.value?.currencies || [];
  const legacySdgPerAed = savedCurrencies.find(item => item.code === 'AED')?.rate || LEGACY_SDG_PER_AED;
  const scale = value => Math.round(Number(value || 0) / legacySdgPerAed);
  const convertRate = value => Math.round(Number(value || 1) / legacySdgPerAed * 10000) / 10000;
  for (const product of data.products || []) {
    product.priceBaseMinor = scale(product.priceSdgMinor);
    product.purchaseBaseMinor = scale(product.purchaseSdgMinor);
    delete product.priceSdgMinor;
    delete product.purchaseSdgMinor;
    product.profitPercent ??= product.purchaseBaseMinor ? Math.max(0, Math.round((product.priceBaseMinor / product.purchaseBaseMinor - 1) * 10000) / 100) : 0;
    if (product.variants?.length) product.stock = product.variants.reduce((sum, variant) => sum + Number(variant.stock || 0), 0);
  }
  for (const invoice of data.invoices || []) {
    const legacyInvoiceRate = invoice.exchangeRate;
    for (const key of ['subtotalBaseMinor', 'discountBaseMinor', 'totalBaseMinor']) invoice[key] = scale(invoice[key]);
    invoice.exchangeRate = convertRate(legacyInvoiceRate);
    if (invoice.currency) invoice.currency.rate = convertRate(invoice.currency.rate || legacyInvoiceRate);
    for (const item of invoice.items || []) {
      item.unitPriceBaseMinor = scale(item.unitPriceBaseMinor);
      item.costBaseMinor = scale(item.costBaseMinor);
      item.lineTotalBaseMinor = scale(item.lineTotalBaseMinor);
    }
  }
  for (const expense of data.expenses || []) expense.amountBaseMinor = scale(expense.amountBaseMinor ?? expense.amountMinor);
  for (const row of data.cashTransactions || []) {
    row.amountBaseMinor = scale(row.amountBaseMinor);
    row.rate = convertRate(row.rate);
  }
  for (const record of data.settings || []) {
    const value = record.value;
    if (record.id === 'main' && value?.currencies) {
      value.currencies = value.currencies.map(item => ({
        ...item,
        rate: item.code === 'AED' ? 1 : convertRate(item.rate)
      })).sort((a, b) => (a.code === 'AED' ? -1 : b.code === 'AED' ? 1 : 0));
    }
  }
  for (const row of data.fxHistory || []) {
    row.oldRate = convertRate(row.oldRate);
    row.newRate = convertRate(row.newRate);
  }
  return data;
}

export async function all(store) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction(store, 'readonly').objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function get(store, id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction(store, 'readonly').objectStore(store).get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function put(store, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, 'readwrite');
    transaction.objectStore(store).put(value);
    transaction.oncomplete = () => resolve(value);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('أُلغيت عملية الحفظ.'));
  });
}
export async function remove(store, id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, 'readwrite');
    transaction.objectStore(store).delete(id);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
}
export async function clear(store) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, 'readwrite');
    transaction.objectStore(store).clear();
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
}
export async function transaction(storeNames, operation) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeNames, 'readwrite');
    let result;
    try {
      const stores = Object.fromEntries(storeNames.map(name => [name, transaction.objectStore(name)]));
      result = operation(stores);
    } catch (error) {
      transaction.abort();
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error || new Error('فشلت العملية على قاعدة البيانات.'));
    transaction.onabort = () => reject(transaction.error || new Error('أُلغيت العملية على قاعدة البيانات.'));
  });
}
export async function dump() {
  const result = {};
  for (const store of STORES) result[store] = await all(store);
  return { schemaVersion: DB_VERSION, exportedAt: new Date().toISOString(), data: result };
}
export async function restore(payload) {
  if (!payload || ![1, 2, DB_VERSION].includes(payload.schemaVersion) || !payload.data) throw new Error('ملف النسخة الاحتياطية غير متوافق.');
  if (payload.schemaVersion === 1) payload.data = upgradeLegacyBackup(payload.data);
  if (payload.schemaVersion === 2) {
    for (const product of payload.data.products || []) {
      if (product.variants?.length) product.stock = product.variants.reduce((sum, variant) => sum + Number(variant.stock || 0), 0);
    }
  }
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORES, 'readwrite');
    for (const name of STORES) {
      const store = transaction.objectStore(name);
      store.clear();
      const rows = payload.data[name];
      if (!Array.isArray(rows)) {
        transaction.abort();
        reject(new Error(`بيانات ${name} غير صالحة في النسخة الاحتياطية.`));
        return;
      }
      rows.forEach(row => store.put(row));
    }
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('تعذرت استعادة النسخة الاحتياطية.'));
  });
}
