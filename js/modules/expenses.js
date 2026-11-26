import { all, put } from './db.js';
export async function listExpenses() { return (await all('expenses')).sort((a, b) => b.date.localeCompare(a.date)); }
export async function saveExpense(expense) {
  if (!expense.title?.trim()) throw new Error('بند المصروف مطلوب.');
  if (!Number.isInteger(expense.amountMinor) || expense.amountMinor <= 0) throw new Error('أدخل مبلغاً صحيحاً أكبر من صفر.');
  const record = { ...expense, id: expense.id || crypto.randomUUID(), title: expense.title.trim(), date: expense.date || new Date().toISOString(), createdAt: new Date().toISOString() };
  await put('expenses', record);
  return record;
}
