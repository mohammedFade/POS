import { all, put } from './db.js';
export async function recordAudit(user, action, details = '') {
  return put('audit', { id: crypto.randomUUID(), user: user?.username || 'النظام', role: user?.role || 'system', action, details: String(details), at: new Date().toISOString() });
}
export async function listAudit() { return (await all('audit')).sort((a, b) => b.at.localeCompare(a.at)); }
