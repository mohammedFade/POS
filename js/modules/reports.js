import { all } from './db.js';
import { currencyByCode, toBaseMinor } from './currency.js';
export async function getReportData(from = '', to = '', currencies = [], filters = {}) {
  const [invoices, expenses, products, movements, cashTransactions] = await Promise.all([
    all('invoices'), all('expenses'), all('products'), all('movements'), all('cashTransactions')
  ]);
  const after = value => (!from || value.slice(0, 10) >= from) && (!to || value.slice(0, 10) <= to);
  const dateInvoices = invoices.filter(row => after(row.createdAt));
  const filteredInvoices = dateInvoices.filter(row =>
    (!filters.user || row.user === filters.user) &&
    (!filters.paymentMethod || row.paymentMethod === filters.paymentMethod) &&
    (!filters.currencyCode || row.currency.code === filters.currencyCode)
  );
  const filteredExpenses = expenses.filter(row =>
    after(row.date) &&
    (!filters.user || row.user === filters.user) &&
    (!filters.currencyCode || row.currency === filters.currencyCode)
  );
  const periodMovements = movements.filter(row => after(row.createdAt));
  const periodCashTransactions = cashTransactions.filter(row =>
    after(row.createdAt) &&
    (!filters.user || row.user === filters.user) &&
    (!filters.paymentMethod || row.method === filters.paymentMethod) &&
    (!filters.currencyCode || row.currency === filters.currencyCode)
  );
  const revenueBaseMinor = filteredInvoices.reduce((sum, row) => sum + row.totalBaseMinor, 0);
  const costBaseMinor = filteredInvoices.reduce((sum, invoice) => sum + invoice.items.reduce((subtotal, item) => subtotal + item.costBaseMinor * item.quantity, 0), 0);
  const expenseBaseMinor = filteredExpenses.reduce((sum, row) => sum + (row.amountBaseMinor ?? row.amountMinor), 0);
  const daily = new Map();
  for (const invoice of filteredInvoices) {
    const day = invoice.createdAt.slice(0, 10);
    daily.set(day, (daily.get(day) || 0) + invoice.totalBaseMinor);
  }
  const best = new Map();
  for (const invoice of filteredInvoices) for (const item of invoice.items) best.set(item.name, (best.get(item.name) || 0) + item.quantity);
  const paymentCounts = new Map();
  for (const invoice of filteredInvoices) paymentCounts.set(invoice.paymentMethod, (paymentCounts.get(invoice.paymentMethod) || 0) + invoice.totalBaseMinor);
  const employeeTotals = new Map();
  const currencyTotals = new Map();
  for (const invoice of filteredInvoices) {
    employeeTotals.set(invoice.userName || invoice.user, (employeeTotals.get(invoice.userName || invoice.user) || 0) + invoice.totalBaseMinor);
    const code = invoice.currency.code;
    const currencyTotal = currencyTotals.get(code) || { amountMinor: 0, baseMinor: 0 };
    currencyTotal.amountMinor += invoice.totalMinor;
    currencyTotal.baseMinor += invoice.totalBaseMinor;
    currencyTotals.set(code, currencyTotal);
  }
  const cashBalances = getCashBreakdown(cashTransactions);
  const dailyCashClosing = new Map();
  const cashRunningBalances = new Map();
  const closingTransactions = cashTransactions
    .filter(row => (!to || row.createdAt.slice(0, 10) <= to) &&
      (!filters.user || row.user === filters.user) &&
      (!filters.paymentMethod || row.method === filters.paymentMethod) &&
      (!filters.currencyCode || row.currency === filters.currencyCode))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const row of closingTransactions) {
    const date = row.createdAt.slice(0, 10);
    const method = row.method || 'cash';
    const bucket = `${method}:${row.currency}`;
    const balance = (cashRunningBalances.get(bucket) || 0) + row.amountMinor;
    cashRunningBalances.set(bucket, balance);
    if (!from || date >= from) dailyCashClosing.set(`${date}:${bucket}`, { date, method, currency: row.currency, closingMinor: balance });
  }
  const fxGainBaseMinor = calculateFxRevaluation(cashTransactions, currencies);
  const productSales = new Map();
  for (const invoice of invoices) {
    for (const item of invoice.items) {
      const current = productSales.get(item.productId) || { quantity: 0, lastSoldAt: '' };
      current.quantity += item.quantity;
      if (invoice.createdAt > current.lastSoldAt) current.lastSoldAt = invoice.createdAt;
      productSales.set(item.productId, current);
    }
  }
  return {
    invoices: filteredInvoices, expenses: filteredExpenses, products, movements: periodMovements, cashTransactions,
    periodCashTransactions,
    dailyCashClosing: [...dailyCashClosing.values()].sort((a, b) => b.date.localeCompare(a.date)),
    availableUsers: [...new Map(dateInvoices.map(row => [row.user, { id: row.user, name: row.userName || row.user }])).values()],
    productSales: [...productSales.entries()],
    revenueBaseMinor, costBaseMinor, expenseBaseMinor,
    daily: [...daily.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    best: [...best.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
    paymentCounts: [...paymentCounts.entries()],
    employeeTotals: [...employeeTotals.entries()].sort((a, b) => b[1] - a[1]),
    currencyTotals: [...currencyTotals.entries()],
    cashBalances,
    fxGainBaseMinor,
    profitBaseMinor: revenueBaseMinor - costBaseMinor - expenseBaseMinor + fxGainBaseMinor
  };
}
export function getCashBalances(transactions) {
  const balances = {};
  for (const row of transactions) balances[row.currency] = (balances[row.currency] || 0) + row.amountMinor;
  return balances;
}
export function getCashBreakdown(transactions) {
  const result = {};
  for (const row of transactions) {
    const key = `${row.method || 'cash'}:${row.currency}`;
    if (!result[key]) result[key] = { method: row.method || 'cash', currency: row.currency, amountMinor: 0, bookBaseMinor: 0 };
    result[key].amountMinor += row.amountMinor;
    result[key].bookBaseMinor += row.amountBaseMinor || 0;
  }
  return Object.values(result);
}
export function calculateFxRevaluation(transactions, currencies) {
  const byCurrency = new Map();
  for (const row of transactions) {
    if (row.currency === 'AED') continue;
    const value = byCurrency.get(row.currency) || { amountMinor: 0, bookBaseMinor: 0 };
    value.amountMinor += row.amountMinor;
    value.bookBaseMinor += row.amountBaseMinor || 0;
    byCurrency.set(row.currency, value);
  }
  let result = 0;
  for (const [code, balance] of byCurrency) {
    const current = currencyByCode(currencies || [], code);
    if (current?.rate > 0) result += toBaseMinor(balance.amountMinor, current) - balance.bookBaseMinor;
  }
  return result;
}
