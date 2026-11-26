import { all, put } from './db.js';
const encoder = new TextEncoder();
async function digest(text) {
  if (!crypto.subtle) throw new Error('تسجيل الدخول الآمن يحتاج إلى localhost أو اتصال HTTPS.');
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function createUser(username, password, role, displayName = username) {
  return saveUser({ username, password, role, displayName, active: true });
}
export async function saveUser({ id, username, password = '', role, displayName, active = true }) {
  const cleanUsername = String(username || '').trim();
  if (!/^[\p{L}\p{N}._-]{3,32}$/u.test(cleanUsername)) throw new Error('اسم المستخدم يجب أن يتكون من 3 إلى 32 حرفاً أو رقماً.');
  if (!['admin', 'sales'].includes(role)) throw new Error('اختر دوراً صالحاً للمستخدم.');
  if (!String(displayName || '').trim()) throw new Error('الاسم الظاهر مطلوب.');
  const users = await all('users');
  const userId = id || cleanUsername.toLowerCase();
  const existing = id ? users.find(user => user.id === userId) : null;
  if (!existing && users.some(user => user.username.toLowerCase() === cleanUsername.toLowerCase())) {
    throw new Error('اسم المستخدم مستخدم مسبقاً.');
  }
  if (!existing && String(password).length < 6) throw new Error('كلمة المرور لا تقل عن 6 أحرف.');
  if (password && String(password).length < 6) throw new Error('كلمة المرور لا تقل عن 6 أحرف.');
  const salt = password ? crypto.randomUUID() : existing?.salt;
  const passwordHash = password ? await digest(`${salt}:${password}`) : existing?.passwordHash;
  const user = {
    ...(existing || {}),
    id: userId,
    username: existing?.username || cleanUsername,
    displayName: String(displayName).trim(),
    role,
    salt,
    passwordHash,
    active: Boolean(active)
  };
  await put('users', user);
  return user;
}
export async function authenticate(username, password) {
  const user = (await all('users')).find(item => item.username.toLowerCase() === username.trim().toLowerCase() && item.active);
  if (!user || user.passwordHash !== await digest(`${user.salt}:${password}`)) return null;
  const { passwordHash, salt, ...safeUser } = user;
  return safeUser;
}
export async function ensureDemoUsers() {
  const users = await all('users');
  if (!users.length) {
    await createUser('admin', 'admin123', 'admin', 'مدير النظام');
    await createUser('sales', 'sales123', 'sales', 'مدير المبيعات');
  }
}
export function can(user, action) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'sales') return ['view', 'pos', 'sell', 'reports', 'inventory-view'].includes(action);
  return false;
}
