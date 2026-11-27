import { all, clear, put } from './modules/db.js';
import { getState, setState } from './modules/state.js';
import { formatMinor, formatBaseAs, parseMinor, currencyByCode, DEFAULT_CURRENCIES, fromBaseMinor, toBaseMinor } from './modules/currency.js';
import { listProducts, saveProduct, deleteProduct, lowStock, generateBarcode } from './modules/products.js';
import { makeSale, listInvoices, invoiceProfitBase } from './modules/pos.js';
import { getReportData, getCashBalances, calculateFxRevaluation } from './modules/reports.js';
import { listExpenses, saveExpense } from './modules/expenses.js';
import { recordAudit, listAudit } from './modules/audit.js';
import { authenticate, ensureDemoUsers, can, saveUser } from './modules/users.js';
import { getSettings, saveSettings } from './modules/settings.js';
import { exportBackup, importBackup } from './modules/backup.js';
import { escapeHTML, toast, openModal, dateInputValue, printPage } from './modules/ui.js';

const root = document.getElementById('view-root');
const nav = document.getElementById('main-nav');
let settings;
let products = [];
let cart = [];
let cartDiscountBaseMinor = 0;
let cartDiscountMode = 'amount';
let cartDiscountPercent = 0;
let selectedCategory = 'الكل';
let displayCurrency = 'AED';
let installPrompt = null;
const activeCharts = [];

const titles = { dashboard: 'الرئيسية', pos: 'نقطة البيع', products: 'المنتجات والمخزون', reports: 'التقارير', expenses: 'المصروفات', settings: 'الإعدادات', users: 'المستخدمون والصلاحيات', audit: 'سجل العمليات' };
const methods = { cash: 'نقدي', bank: 'تحويل بنكي', bankak: 'بنكك' };
const currencies = () => settings?.currencies?.filter(item => item.enabled) || DEFAULT_CURRENCIES;
const currency = () => currencyByCode(currencies(), displayCurrency);
const today = () => dateInputValue();
const money = baseMinor => formatBaseAs(baseMinor, currency());
const safeNumber = value => Number.isFinite(Number(value)) ? Number(value) : 0;
async function compressImageFile(file, maxDimension = 640) {
  if (!file || !file.size) return '';
  if (!file.type.startsWith('image/')) throw new Error('اختر ملف صورة صالحاً.');
  if (file.size > 12 * 1024 * 1024) throw new Error('حجم الصورة يتجاوز 12 ميغابايت.');
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error('تعذر فتح الصورة المختارة.'); }
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  if (!context) { bitmap.close(); throw new Error('تعذر معالجة الصورة في هذا المتصفح.'); }
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.8);
}
const viewAllowed = view => {
  const action = { dashboard: 'view', pos: 'pos', products: 'inventory-view', reports: 'reports', expenses: 'admin', settings: 'admin', users: 'admin', audit: 'admin' }[view];
  return can(getState().user, action);
};

async function initialize() {
  await ensureDemoUsers();
  settings = await getSettings();
  const savedTheme = localStorage.getItem('refd-theme') || 'dark';
  document.documentElement.dataset.theme = savedTheme;
  document.getElementById('today-label').textContent = new Intl.DateTimeFormat('ar', { dateStyle: 'full' }).format(new Date());
  document.getElementById('theme-toggle').addEventListener('click', toggleTheme);
  document.getElementById('display-currency').addEventListener('change', async event => {
    displayCurrency = event.target.value;
    setState({ displayCurrency });
    await render();
  });
  document.getElementById('login-form').addEventListener('submit', login);
  document.getElementById('logout-btn').addEventListener('click', logout);
  document.getElementById('mobile-menu').addEventListener('click', () => document.getElementById('sidebar').classList.toggle('open'));
  document.getElementById('stock-alert-btn').addEventListener('click', () => navigate('products', true));
  document.getElementById('global-search').addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.value.trim()) {
      navigate('pos');
      setTimeout(() => {
        const search = document.getElementById('pos-search');
        if (search) { search.value = event.target.value; search.dispatchEvent(new Event('input', { bubbles: true })); }
      }, 0);
    }
  });
  nav.addEventListener('click', event => {
    const button = event.target.closest('[data-view]');
    if (button) navigate(button.dataset.view);
  });
  root.addEventListener('click', handleClick);
  root.addEventListener('keydown', handleRootKeydown);
  root.addEventListener('input', handleInput);
  root.addEventListener('change', handleChange);
  root.addEventListener('submit', handleSubmit);
  document.getElementById('modal-root').addEventListener('click', handleModalClick);
  window.addEventListener('online', updateConnection);
  window.addEventListener('offline', updateConnection);
  updateConnection();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('./sw.js').catch(error => console.error('تعذر تسجيل Service Worker:', error));
  if (navigator.storage?.persist) navigator.storage.persist().then(persisted => { if (!persisted) console.info('قد يحذف المتصفح البيانات المحلية عند انخفاض المساحة.'); }).catch(error => console.error('تعذر طلب التخزين الدائم:', error));
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event;
    document.getElementById('install-btn').classList.remove('hidden');
  });
  document.getElementById('install-btn').addEventListener('click', installApp);
  const remembered = sessionStorage.getItem('refd-user');
  if (remembered) {
    try {
      const sessionUser = JSON.parse(remembered);
      const storedUser = (await all('users')).find(item => item.username.toLowerCase() === String(sessionUser.username || '').toLowerCase() && item.active);
      if (!storedUser) throw new Error('انتهت صلاحية الجلسة. سجّل الدخول مجدداً.');
      const { passwordHash, salt, ...safeUser } = storedUser;
      setState({ user: safeUser });
      sessionStorage.setItem('refd-user', JSON.stringify(safeUser));
      await showApp();
    } catch (error) {
      console.error(error);
      sessionStorage.removeItem('refd-user');
      showLogin();
      document.getElementById('login-error').textContent = error.message || 'تعذر استعادة الجلسة.';
    }
  } else showLogin();
}

function showLogin() {
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('app-shell').classList.add('hidden');
}
async function login(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const errorNode = document.getElementById('login-error');
  errorNode.textContent = '';
  try {
    const user = await authenticate(String(form.get('username') || ''), String(form.get('password') || ''));
    if (!user) { errorNode.textContent = 'اسم المستخدم أو كلمة المرور غير صحيح.'; return; }
    setState({ user });
    sessionStorage.setItem('refd-user', JSON.stringify(user));
    await recordAudit(user, 'تسجيل الدخول');
    await showApp();
  } catch (error) { errorNode.textContent = error.message || 'تعذر تسجيل الدخول.'; }
}
async function logout() {
  await recordAudit(getState().user, 'تسجيل الخروج');
  sessionStorage.removeItem('refd-user');
  setState({ user: null });
  showLogin();
}
async function showApp() {
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');
  const user = getState().user;
  document.getElementById('user-label').innerHTML = `${escapeHTML(user.displayName)}<small id="role-label">${user.role === 'admin' ? 'مدير النظام' : 'مدير المبيعات'}</small>`;
  document.getElementById('user-avatar').textContent = user.displayName.slice(0, 1);
  document.querySelectorAll('.admin-only').forEach(element => element.classList.toggle('hidden', user.role !== 'admin'));
  if (user.role === 'sales' && ['settings', 'users', 'audit', 'expenses'].includes(getState().view)) setState({ view: 'dashboard' });
  displayCurrency = currencies().some(item => item.code === getState().displayCurrency) ? getState().displayCurrency : 'AED';
  syncCurrencySelect();
  await refreshProducts();
  await render();
}
function syncCurrencySelect() {
  const select = document.getElementById('display-currency');
  select.innerHTML = currencies().map(item => `<option value="${escapeHTML(item.code)}">${escapeHTML(item.code)}</option>`).join('');
  select.value = displayCurrency;
}
function updateConnection() {
  const online = navigator.onLine;
  document.getElementById('connection-label').textContent = online ? 'متصل' : 'غير متصل';
  document.querySelector('.status-dot').classList.toggle('offline', !online);
}
async function installApp() {
  if (!installPrompt) return;
  await installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  document.getElementById('install-btn').classList.add('hidden');
}
function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('refd-theme', next);
  render();
}
async function refreshProducts() {
  products = await listProducts();
  const count = lowStock(products).length;
  const badge = document.getElementById('stock-alert-count');
  badge.textContent = count;
  badge.classList.toggle('hidden', !count);
}
function navigate(view, force = false) {
  if (!viewAllowed(view)) { if (!force) toast('ليست لديك صلاحية للوصول إلى هذه الشاشة.', 'error'); return; }
  setState({ view });
  document.getElementById('sidebar').classList.remove('open');
  document.querySelectorAll('.nav-link[data-view]').forEach(button => button.classList.toggle('active', button.dataset.view === view));
  document.getElementById('page-title').textContent = titles[view] || titles.dashboard;
  render();
}
async function render() {
  destroyCharts();
  const view = getState().view;
  if (!viewAllowed(view)) setState({ view: 'dashboard' });
  syncCurrencySelect();
  document.getElementById('page-title').textContent = titles[getState().view] || titles.dashboard;
  if (getState().view === 'dashboard') await renderDashboard();
  else if (getState().view === 'pos') renderPos();
  else if (getState().view === 'products') await renderProducts();
  else if (getState().view === 'reports') await renderReports();
  else if (getState().view === 'expenses') await renderExpenses();
  else if (getState().view === 'settings') await renderSettings();
  else if (getState().view === 'users') await renderUsers();
  else if (getState().view === 'audit') await renderAudit();
  enhanceTables();
}
function enhanceTables() {
  for (const table of root.querySelectorAll('table')) {
    if (table.dataset.enhanced === 'true' || !table.tBodies.length) continue;
    table.dataset.enhanced = 'true';
    const panel = table.closest('.panel') || table.parentElement;
    let search = panel.querySelector('#product-search, #audit-search');
    const controls = document.createElement('div');
    controls.className = 'table-controls no-print';
    if (!search) {
      search = document.createElement('input');
      search.type = 'search';
      search.placeholder = 'بحث في الجدول...';
      search.setAttribute('aria-label', 'بحث في الجدول');
      controls.append(search);
    }
    const status = document.createElement('span');
    status.className = 'muted';
    status.setAttribute('aria-live', 'polite');
    const previous = document.createElement('button');
    previous.type = 'button';
    previous.className = 'button small secondary';
    previous.textContent = 'السابق';
    previous.setAttribute('aria-label', 'الصفحة السابقة');
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'button small secondary';
    next.textContent = 'التالي';
    next.setAttribute('aria-label', 'الصفحة التالية');
    controls.append(status, previous, next);
    const tableWrapper = table.closest('.table-wrap') || table;
    tableWrapper.parentElement.insertBefore(controls, tableWrapper);
    const state = { page: 0, pageSize: 20, sortColumn: -1, direction: 1 };
    const body = table.tBodies[0];
    const rows = [...body.rows];
    const renderRows = () => {
      const query = search.value.trim().toLocaleLowerCase('ar');
      let matches = rows.filter(row => row.textContent.toLocaleLowerCase('ar').includes(query));
      if (state.sortColumn >= 0) {
        const index = state.sortColumn;
        matches.sort((left, right) => compareTableValues(left.cells[index]?.textContent || '', right.cells[index]?.textContent || '') * state.direction);
      }
      const pages = Math.max(1, Math.ceil(matches.length / state.pageSize));
      state.page = Math.min(state.page, pages - 1);
      const start = state.page * state.pageSize;
      const visible = new Set(matches.slice(start, start + state.pageSize));
      rows.forEach(row => { row.style.display = visible.has(row) ? '' : 'none'; });
      status.textContent = matches.length ? `${start + 1}–${Math.min(start + state.pageSize, matches.length)} من ${matches.length}` : 'لا توجد نتائج';
      previous.disabled = state.page === 0;
      next.disabled = state.page >= pages - 1;
    };
    search.addEventListener('input', () => { state.page = 0; renderRows(); });
    previous.addEventListener('click', () => { state.page = Math.max(0, state.page - 1); renderRows(); });
    next.addEventListener('click', () => { state.page += 1; renderRows(); });
    [...table.tHead?.rows[0]?.cells || []].forEach((heading, index) => {
      heading.tabIndex = 0;
      heading.setAttribute('aria-sort', 'none');
      const sort = () => {
        state.direction = state.sortColumn === index ? -state.direction : 1;
        state.sortColumn = index;
        [...table.tHead.rows[0].cells].forEach(cell => cell.setAttribute('aria-sort', 'none'));
        heading.setAttribute('aria-sort', state.direction === 1 ? 'ascending' : 'descending');
        renderRows();
      };
      heading.addEventListener('click', sort);
      heading.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); sort(); }
      });
    });
    renderRows();
  }
}
function compareTableValues(left, right) {
  const normalize = value => value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/٬/g, '').replace(/٫/g, '.').replace(/[^\d.-]/g, '');
  const a = normalize(left);
  const b = normalize(right);
  if (a && b && Number.isFinite(Number(a)) && Number.isFinite(Number(b))) return Number(a) - Number(b);
  return left.trim().localeCompare(right.trim(), 'ar', { numeric: true, sensitivity: 'base' });
}
function pageHead(title, description, actions = '') {
  return `<div class="page-head"><div><p class="eyebrow">نظرة عامة</p><h1>${title}</h1><p>${description}</p></div><div class="toolbar no-print">${actions}</div></div>`;
}
function metric(label, value, note, icon) {
  return `<article class="metric-card glass"><span class="metric-icon">${icon}</span><div class="metric-label">${label}</div><div class="metric-value">${value}</div><div class="metric-note">${note}</div></article>`;
}
function makeLineChart(entries) {
  return entries.length ? '<canvas id="sales-line" aria-label="مبيعات الأيام الأخيرة"></canvas>' : '<div class="empty-state">ابدأ باستخدام النظام لعرض حركة المبيعات.</div>';
}
function makeBars(entries) {
  return entries.length ? '<canvas id="top-products" aria-label="الأكثر مبيعاً"></canvas>' : '<div class="empty-state">لا توجد بيانات مبيعات بعد.</div>';
}
function destroyCharts() {
  while (activeCharts.length) activeCharts.pop().destroy();
}
function chartColors() {
  const styles = getComputedStyle(document.documentElement);
  return { text: styles.getPropertyValue('--muted').trim(), grid: styles.getPropertyValue('--line').trim(), primary: styles.getPropertyValue('--primary').trim(), secondary: styles.getPropertyValue('--secondary').trim() };
}
function drawCharts(daily, top, payments = [], categories = []) {
  if (!window.Chart) return;
  const colors = chartColors();
  Chart.defaults.font.family = 'CairoLocal, Tahoma, sans-serif';
  Chart.defaults.color = colors.text;
  const line = document.getElementById('sales-line');
  if (line && daily.length) activeCharts.push(new Chart(line, {
    type: 'line', data: { labels: daily.map(row => row[0].slice(5)), datasets: [{ label: `المبيعات (${currency().code})`, data: daily.map(row => fromBaseMinor(row[1], currency()) / (10 ** currency().decimals)), borderColor: colors.primary, backgroundColor: `${colors.primary}25`, fill: true, tension: .35, pointRadius: 2 }] },
    options: { maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: { display: false } }, y: { beginAtZero: true, grid: { color: colors.grid } } } }
  }));
  const bars = document.getElementById('top-products');
  if (bars && top.length) activeCharts.push(new Chart(bars, {
    type: 'bar', data: { labels: top.map(row => row[0]), datasets: [{ label: 'الوحدات', data: top.map(row => row[1]), backgroundColor: [colors.primary, colors.secondary, '#f5bd62', '#ff7888', '#73a6ff', '#bd8bff'], borderRadius: 7 }] },
    options: { maintainAspectRatio: false, indexAxis: 'y', plugins: { legend: { display: false } }, scales: { x: { beginAtZero: true, grid: { color: colors.grid } }, y: { grid: { display: false } } } }
  }));
  const doughnut = document.getElementById('payment-chart');
  if (doughnut && payments.length) activeCharts.push(new Chart(doughnut, {
    type: 'doughnut', data: { labels: payments.map(row => methods[row[0]] || row[0]), datasets: [{ data: payments.map(row => row[1] / 100), backgroundColor: [colors.primary, colors.secondary, '#f5bd62'], borderWidth: 0 }] },
    options: { maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } }
  }));
  const radar = document.getElementById('category-chart');
  if (radar && categories.length) activeCharts.push(new Chart(radar, {
    type: 'radar', data: { labels: categories.map(row => row[0]), datasets: [{ label: 'الوحدات المباعة', data: categories.map(row => row[1]), borderColor: colors.secondary, backgroundColor: `${colors.secondary}33`, pointBackgroundColor: colors.secondary }] },
    options: { maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { r: { grid: { color: colors.grid }, pointLabels: { color: colors.text } } } }
  }));
}
async function renderDashboard() {
  products = await listProducts();
  const [invoices, expenses, transactions] = await Promise.all([listInvoices(), listExpenses(), all('cashTransactions')]);
  const start = today();
  const month = start.slice(0, 7);
  const todaySales = invoices.filter(row => row.createdAt.slice(0, 10) === start);
  const monthSales = invoices.filter(row => row.createdAt.slice(0, 7) === month);
  const dailyBase = todaySales.reduce((sum, row) => sum + row.totalBaseMinor, 0);
  const monthlyBase = monthSales.reduce((sum, row) => sum + row.totalBaseMinor, 0);
  const profitBase = invoices.reduce((sum, row) => sum + invoiceProfitBase(row), 0) - expenses.reduce((sum, row) => sum + (row.amountBaseMinor ?? row.amountMinor), 0) + calculateFxRevaluation(transactions, settings.currencies);
  const inventoryBase = products.reduce((sum, item) => sum + (item.purchaseBaseMinor || 0) * item.stock, 0);
  const low = lowStock(products);
  const balances = getCashBalances(transactions);
  const lastBackup = Number(localStorage.getItem('refd-last-backup') || 0);
  const backupReminder = !lastBackup || Date.now() - lastBackup > 30 * 86400000
    ? '<div class="notice">تذكير: أنشئ نسخة احتياطية حديثة لحماية بيانات المتجر.</div>' : '';
  const demo = `<button class="button secondary admin-only" data-action="load-demo">تحميل بيانات تجريبية</button>`;
  const dailyRows = [...new Set(invoices.map(row => row.createdAt.slice(0, 10)))].sort().slice(-14).map(day => [day, invoices.filter(row => row.createdAt.slice(0, 10) === day).reduce((sum, row) => sum + row.totalBaseMinor, 0)]);
  const paymentRows = [...new Map(invoices.map(row => [row.paymentMethod, invoices.filter(item => item.paymentMethod === row.paymentMethod).reduce((sum, item) => sum + item.totalBaseMinor, 0)])).entries()];
  const categoryTotals = new Map();
  for (const invoice of invoices) for (const line of invoice.items) {
    const category = products.find(item => item.id === line.productId)?.category || 'عام';
    categoryTotals.set(category, (categoryTotals.get(category) || 0) + line.quantity);
  }
  root.innerHTML = `${pageHead('مرحباً بك 👋', 'إليك ملخص أداء متجرك اليوم.', demo)}${backupReminder}
    <div class="grid metrics-grid">${metric('مبيعات اليوم', money(dailyBase), `${todaySales.length} فاتورة`, '↗')}${metric('مبيعات الشهر', money(monthlyBase), `${monthSales.length} فاتورة`, '▤')}${metric('صافي الربح التراكمي', money(profitBase), 'بعد تكلفة البضاعة والمصروفات', '◈')}${metric('قيمة المخزون', money(inventoryBase), `${products.length} صنف`, '▦')}</div>
    <div class="grid two-col"><section class="panel glass"><div class="panel-title"><h2>حركة المبيعات</h2><small>آخر 14 يوماً • ${escapeHTML(currency().code)}</small></div><div class="chart-wrap">${makeLineChart(dailyRows)}</div></section>
    <section class="panel glass"><div class="panel-title"><h2>الأكثر مبيعاً</h2><small>حسب الكمية</small></div><div class="chart-wrap">${makeBars(countTopItems(invoices))}</div></section></div>
    <div class="grid two-col"><section class="panel glass"><div class="panel-title"><h2>المبيعات حسب طريقة الدفع</h2></div><div class="chart-wrap"><canvas id="payment-chart" aria-label="المبيعات حسب طريقة الدفع"></canvas></div></section><section class="panel glass"><div class="panel-title"><h2>مقارنة التصنيفات</h2></div><div class="chart-wrap"><canvas id="category-chart" aria-label="مقارنة التصنيفات"></canvas></div></section></div>
    <div class="grid two-col"><section class="panel glass"><div class="panel-title"><h2>آخر العمليات</h2><button class="button small secondary" data-view="reports">عرض التقارير</button></div>${renderRecent(invoices.slice(0, 6))}</section>
    <section class="panel glass"><div class="panel-title"><h2>تنبيهات المخزون</h2><span class="status-pill ${low.length ? 'warning' : ''}">${low.length} أصناف</span></div>${low.length ? `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>الصنف</th><th>المتاح</th><th>الحد الأدنى</th></tr></thead><tbody>${low.slice(0, 6).map(item => `<tr><td data-label="الصنف">${escapeHTML(item.name)}</td><td data-label="المتاح"><span class="status-pill warning">${item.stock}</span></td><td data-label="الحد الأدنى">${item.minStock}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state">المخزون بحالة جيدة.</div>'}</section></div>
    <section class="panel glass"><div class="panel-title"><h2>أرصدة الصناديق حسب العملة</h2><small>المبيعات المسجلة حسب وسيلة الدفع</small></div><div class="report-kpis">${currencies().map(item => `<div>${escapeHTML(item.name)}<b>${formatMinor(balances[item.code] || 0, item)}</b><small class="muted">1 ${escapeHTML(item.code)} = ${escapeHTML(String(item.rate))} د.إ</small></div>`).join('')}</div></section>`;
  drawCharts(dailyRows, countTopItems(invoices), paymentRows, [...categoryTotals.entries()]);
  root.querySelectorAll('.admin-only').forEach(button => button.classList.toggle('hidden', getState().user.role !== 'admin'));
}
function countTopItems(invoices) {
  const counts = new Map();
  invoices.forEach(invoice => invoice.items.forEach(item => counts.set(item.name, (counts.get(item.name) || 0) + item.quantity)));
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
}
function renderRecent(invoices) {
  if (!invoices.length) return '<div class="empty-state">لا توجد فواتير حتى الآن.</div>';
  return `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>رقم الفاتورة</th><th>التاريخ</th><th>العميل</th><th>الإجمالي</th><th>البائع</th></tr></thead><tbody>${invoices.map(row => `<tr><td data-label="الفاتورة">${escapeHTML(row.number)}</td><td data-label="التاريخ">${new Date(row.createdAt).toLocaleDateString('ar')}</td><td data-label="العميل">${escapeHTML(row.customerPhone || '—')}</td><td data-label="الإجمالي">${formatMinor(row.totalMinor, row.currency)}</td><td data-label="البائع">${escapeHTML(row.userName)}</td></tr>`).join('')}</tbody></table></div>`;
}
function renderPos() {
  const categories = ['الكل', ...new Set(products.map(item => item.category || 'عام'))];
  const visible = products.filter(item => selectedCategory === 'الكل' || (item.category || 'عام') === selectedCategory);
  const currencyOptions = currencies().map(item => `<option value="${escapeHTML(item.code)}">${escapeHTML(item.code)}</option>`).join('');
  root.innerHTML = `${pageHead('نقطة البيع', 'ابحث عن المنتجات وأضفها إلى الفاتورة.', '<span class="status-pill">F2 بحث • F4 خصم • F8 عملة • F9 دفع • Esc إلغاء</span>')}
    <div class="pos-layout"><section class="pos-catalog panel glass"><div class="pos-tools"><input id="pos-search" class="pos-search" placeholder="ابحث بالاسم أو الباركود..." aria-label="بحث المنتجات"><select id="pos-currency" class="field-control" aria-label="عملة الفاتورة">${currencyOptions}</select></div>
      <div class="category-pills">${categories.map(category => `<button class="category-pill ${category === selectedCategory ? 'active' : ''}" data-category="${escapeHTML(category)}">${escapeHTML(category)}</button>`).join('')}</div>
      <div class="product-grid" id="pos-product-grid">${visible.map(item => {
        const variantSearch = (item.variants || []).map(variant => `${variant.name} ${variant.barcode}`).join(' ');
        const image = item.imageDataUrl ? `<img class="product-image" src="${escapeHTML(item.imageDataUrl)}" alt="">` : `<div class="product-emoji">${escapeHTML(item.emoji || '📦')}</div>`;
        return `<article class="product-card" tabindex="0" role="button" data-action="add-cart" data-id="${escapeHTML(item.id)}" data-search="${escapeHTML(`${item.name} ${item.barcode} ${item.category} ${variantSearch}`.toLowerCase())}" aria-label="إضافة ${escapeHTML(item.name)} إلى السلة">${image}<h3>${escapeHTML(item.name)}</h3><p>${escapeHTML(item.barcode || 'بدون باركود')}${item.variants?.length ? ' • متغيرات' : ''}</p><div class="product-price">${formatBaseAs(item.priceBaseMinor, currency())}</div><div class="stock-note">${item.stock > 0 ? `المتاح ${item.stock} ${escapeHTML(item.unit || 'قطعة')}` : 'نفد المخزون'}</div></article>`;
      }).join('') || '<div class="empty-state">لا توجد منتجات مطابقة.</div>'}</div>
    </section><aside class="pos-cart panel glass"><div class="panel-title"><h2>سلة البيع</h2><button class="button small secondary" data-action="clear-cart">تفريغ</button></div><div id="cart-lines" class="cart-lines">${renderCartLines()}</div>
      <div class="cart-totals"><div class="total-row"><span>الإجمالي قبل الخصم</span><b id="cart-subtotal">${formatBaseAs(cartSubtotal(), currency())}</b></div><div class="total-row"><span>الخصم</span><span class="toolbar"><input id="cart-discount" class="field-control" type="number" min="0" ${cartDiscountMode === 'percent' ? 'max="100"' : ''} step="0.01" value="${cartDiscountInput()}" style="width:95px;height:36px" aria-label="قيمة الخصم"><select id="cart-discount-type" class="field-control" aria-label="نوع الخصم" style="height:36px"><option value="amount" ${cartDiscountMode === 'amount' ? 'selected' : ''}>مبلغ</option><option value="percent" ${cartDiscountMode === 'percent' ? 'selected' : ''}>%</option></select></span></div><div class="total-row grand"><span>المطلوب</span><b id="cart-total">${formatBaseAs(cartTotal(), currency())}</b></div><div class="total-row"><span>المبلغ المستلم (${currency().code})</span><input id="received-amount" type="number" min="0" step="${1 / (10 ** currency().decimals)}" style="width:115px" aria-label="المبلغ المستلم"></div><div class="total-row"><span>الباقي</span><b id="cart-change">${formatMinor(0, currency())}</b></div></div>
      <div class="form-grid"><label>طريقة الدفع<select id="payment-method" class="field-control"><option value="cash">نقدي</option><option value="bank">تحويل بنكي</option><option value="bankak">بنكك</option></select></label><label>رقم جوال العميل<input id="customer-phone" type="tel" placeholder="اختياري"></label><label id="payment-reference-label" class="wide hidden">رقم العملية<input id="payment-reference" autocomplete="off"></label></div>
      <button class="button primary full" data-action="checkout" style="margin-top:13px">إتمام البيع والدفع — F9</button>
    </aside></div>`;
  const select = document.getElementById('pos-currency');
  select.value = displayCurrency;
}
function cartLineKey(line) { return `${line.product.id}::${line.variant?.barcode || ''}`; }
function linePriceBaseMinor(line) { return line.variant?.priceBaseMinor ?? line.product.priceBaseMinor; }
function lineGrossBaseMinor(line) { return linePriceBaseMinor(line) * line.quantity; }
function lineDiscountBaseMinor(line) { return Math.round(lineGrossBaseMinor(line) * Number(line.discountPercent || 0) / 100); }
function lineAvailable(line) { return line.variant ? line.variant.stock : line.product.stock; }
function cartSubtotal() { return cart.reduce((sum, line) => sum + lineGrossBaseMinor(line), 0); }
function cartLineDiscountTotal() { return cart.reduce((sum, line) => sum + lineDiscountBaseMinor(line), 0); }
function cartDiscountBase() {
  const afterLineDiscount = Math.max(0, cartSubtotal() - cartLineDiscountTotal());
  if (cartDiscountMode === 'percent') return Math.round(afterLineDiscount * cartDiscountPercent / 100);
  return Math.min(afterLineDiscount, cartDiscountBaseMinor);
}
function cartTotalDiscount() { return cartLineDiscountTotal() + cartDiscountBase(); }
function cartTotal() { return Math.max(0, cartSubtotal() - cartTotalDiscount()); }
function cartDiscountInput() {
  const current = currency();
  if (cartDiscountMode === 'percent') return String(cartDiscountPercent || 0);
  return current ? (fromBaseMinor(cartDiscountBaseMinor, current) / (10 ** current.decimals)).toFixed(current.decimals) : '0';
}
function renderCartLines() {
  if (!cart.length) return '<div class="empty-state">السلة فارغة. اختر صنفاً للبدء.</div>';
  return cart.map(line => `<div class="cart-line" data-cart-key="${escapeHTML(cartLineKey(line))}"><div><h4>${escapeHTML(line.product.name)}${line.variant ? ` — ${escapeHTML(line.variant.name)}` : ''}</h4><small class="cart-line-amount">${formatBaseAs(lineGrossBaseMinor(line) - lineDiscountBaseMinor(line), currency())} • ${lineAvailable(line)} متاح</small><label>خصم السطر % <input class="field-control cart-line-discount" type="number" min="0" max="100" step=".01" value="${Number(line.discountPercent || 0)}" data-line-discount="${escapeHTML(cartLineKey(line))}" aria-label="خصم ${escapeHTML(line.product.name)}"></label></div><div class="quantity-control"><button data-action="cart-qty" data-key="${escapeHTML(cartLineKey(line))}" data-step="-1" aria-label="تقليل الكمية">−</button><input value="${line.quantity}" readonly aria-label="الكمية"><button data-action="cart-qty" data-key="${escapeHTML(cartLineKey(line))}" data-step="1" aria-label="زيادة الكمية">+</button><button class="icon-action" data-action="remove-cart" data-key="${escapeHTML(cartLineKey(line))}" aria-label="حذف الصنف">×</button></div></div>`).join('');
}
async function renderProducts() {
  products = await listProducts();
  const query = root.querySelector('#product-search')?.value?.toLowerCase() || '';
  const filtered = products.filter(item => `${item.name} ${item.barcode} ${item.category} ${(item.variants || []).map(variant => `${variant.name} ${variant.barcode}`).join(' ')}`.toLowerCase().includes(query));
  const count = lowStock(products).length;
  root.innerHTML = `${pageHead('المنتجات والمخزون', 'إدارة الأصناف والكميات وأسعار البيع والتكلفة.', `<button class="button secondary admin-only" data-action="receive-stock">استلام بضاعة</button><button class="button primary admin-only" data-action="new-product">＋ إضافة منتج</button>`)}
    ${count ? `<div class="notice">يوجد ${count} صنفاً عند حد التنبيه أو أقل.</div>` : ''}
    <section class="panel glass"><div class="toolbar" style="margin-bottom:13px"><input id="product-search" placeholder="بحث بالاسم أو الباركود..." aria-label="بحث المنتجات" value="${escapeHTML(query)}"><span class="muted" id="product-count">${filtered.length} منتج</span></div>
    ${filtered.length ? `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>المنتج</th><th>الباركود</th><th>التصنيف</th><th>سعر البيع (د.إ)</th><th>الشراء (د.إ)</th><th>الربح</th><th>المخزون</th><th>إجراءات</th></tr></thead><tbody>${filtered.map(item => `<tr><td data-label="المنتج">${escapeHTML(item.name)} ${item.variants?.length ? '<span class="status-pill">متغيرات</span>' : ''}</td><td data-label="الباركود" class="code">${escapeHTML(item.barcode)}</td><td data-label="التصنيف">${escapeHTML(item.category || 'عام')}</td><td data-label="سعر البيع">${formatMinor(item.priceBaseMinor, currencyByCode(settings.currencies, 'AED'))}</td><td data-label="الشراء">${formatMinor(item.purchaseBaseMinor || 0, currencyByCode(settings.currencies, 'AED'))}</td><td data-label="الربح">${Number(item.profitPercent || 0)}%</td><td data-label="المخزون"><span class="status-pill ${item.stock <= item.minStock ? 'warning' : ''}">${item.stock} ${escapeHTML(item.unit || 'قطعة')}</span></td><td data-label="إجراءات"><button class="icon-action admin-only" data-action="edit-product" data-id="${escapeHTML(item.id)}" aria-label="تعديل ${escapeHTML(item.name)}">✎</button> <button class="icon-action admin-only" data-action="delete-product" data-id="${escapeHTML(item.id)}" aria-label="حذف ${escapeHTML(item.name)}">⌫</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state">لا توجد منتجات. أضف منتجاً جديداً أو حمّل بيانات تجريبية.</div>'}
    </section>`;
  root.querySelectorAll('.admin-only').forEach(button => button.classList.toggle('hidden', getState().user.role !== 'admin'));
}
function productForm(product = null) {
  if (getState().user.role !== 'admin') throw new Error('إدارة المنتجات متاحة لمدير النظام فقط.');
  const current = product || { name: '', barcode: generateBarcode(), category: '', priceBaseMinor: 0, purchaseBaseMinor: 0, profitPercent: 0, stock: 0, minStock: 3, unit: 'قطعة', emoji: '📦', variants: [] };
  const value = minor => (Number(minor || 0) / 100).toFixed(2);
  const variantRows = (current.variants || []).map(variantEditorRow).join('');
  openModal(product ? 'تعديل منتج' : 'إضافة منتج', `<form class="form-grid">
    <label>اسم المنتج<input name="name" required value="${escapeHTML(current.name)}"></label><label>الباركود<input name="barcode" value="${escapeHTML(current.barcode)}"><button type="button" class="button small secondary" data-modal-action="barcode">توليد باركود</button></label>
    <label>التصنيف<input name="category" value="${escapeHTML(current.category || '')}" placeholder="مثال: مشروبات"></label><label>وحدة القياس<input name="unit" value="${escapeHTML(current.unit || 'قطعة')}"></label>
    <label class="wide">صورة المنتج (اختياري)<input name="image" type="file" accept="image/*"><small>تُضغط الصورة وتُحفظ محلياً على هذا الجهاز.</small></label>
    <label>سعر الشراء للوحدة (د.إ)<input name="purchase" type="number" min="0" step=".01" required value="${value(current.purchaseBaseMinor)}"></label><label>نسبة الربح على سعر الشراء (%)<input name="profitPercent" type="number" min="0" max="10000" step=".01" required value="${Number(current.profitPercent || 0)}"></label>
    <label>سعر البيع للوحدة (د.إ)<input name="price" type="number" min="0" step=".01" required value="${value(current.priceBaseMinor)}"></label><p class="muted" id="profit-preview" aria-live="polite">السعر المقترح = سعر الشراء × (1 + نسبة الربح).</p>
    <label>الكمية المتاحة<input name="stock" type="number" min="0" step="1" required value="${current.stock}"><small>عند إضافة متغيرات، الكمية تُحسب من أرصدة المتغيرات.</small></label><label>حد تنبيه المخزون<input name="minStock" type="number" min="0" step="1" value="${current.minStock}"></label>
    <section class="wide variant-editor"><div class="panel-title"><h3>المتغيرات (مقاس / لون)</h3><button class="button small secondary" type="button" data-modal-action="add-variant">＋ إضافة متغير</button></div><div id="variant-rows">${variantRows}</div><small class="muted">لكل متغير باركود ومخزون مستقل، وسعر بيع اختياري.</small></section>
    <div class="wide toolbar"><button class="button primary" type="submit">حفظ المنتج</button><button class="button secondary" type="button" data-modal-action="close">إلغاء</button></div>
  </form>`, async (form, close) => {
    const variantNames = form.getAll('variantName');
    const variantBarcodes = form.getAll('variantBarcode');
    const variantStocks = form.getAll('variantStock');
    const variantPrices = form.getAll('variantPrice');
    const variants = variantNames.map((name, index) => ({
      name: String(name || ''),
      barcode: String(variantBarcodes[index] || ''),
      stock: Number(variantStocks[index]),
      priceBaseMinor: String(variantPrices[index] || '').trim() ? parseMinor(variantPrices[index]) : null
    }));
    const imageDataUrl = await compressImageFile(form.get('image'), 640) || current.imageDataUrl || '';
    const saved = await saveProduct({ ...current, id: current.id || crypto.randomUUID(), name: String(form.get('name')), barcode: String(form.get('barcode') || generateBarcode()), category: String(form.get('category') || 'عام'), unit: String(form.get('unit') || 'قطعة'), priceBaseMinor: parseMinor(form.get('price')), purchaseBaseMinor: parseMinor(form.get('purchase') || 0), profitPercent: Number(form.get('profitPercent')), stock: Number(form.get('stock')), minStock: Number(form.get('minStock') || 0), variants, imageDataUrl, emoji: current.emoji || '📦' });
    await recordAudit(getState().user, product ? 'تعديل منتج' : 'إضافة منتج', saved.name);
    close();
    await refreshProducts();
    await render();
    toast('تم حفظ المنتج بنجاح.');
  });
  const modal = document.querySelector('#modal-root form');
  const purchaseInput = modal.elements.purchase;
  const marginInput = modal.elements.profitPercent;
  const priceInput = modal.elements.price;
  const setPriceFromMargin = () => {
    const purchaseMinor = parseMinor(purchaseInput.value || 0);
    const margin = Number(marginInput.value);
    if (Number.isFinite(margin) && margin >= 0) priceInput.value = value(Math.round(purchaseMinor * (1 + margin / 100)));
  };
  const setMarginFromPrice = () => {
    const purchaseMinor = parseMinor(purchaseInput.value || 0);
    const priceMinor = parseMinor(priceInput.value || 0);
    if (purchaseMinor > 0) marginInput.value = Math.max(0, (priceMinor / purchaseMinor - 1) * 100).toFixed(2);
  };
  purchaseInput.addEventListener('input', setPriceFromMargin);
  marginInput.addEventListener('input', setPriceFromMargin);
  priceInput.addEventListener('input', setMarginFromPrice);
}
function variantEditorRow(variant = {}) {
  const price = variant.priceBaseMinor == null ? '' : (Number(variant.priceBaseMinor) / 100).toFixed(2);
  return `<div class="variant-editor-row" data-variant-row>
    <label>الاسم<input name="variantName" required value="${escapeHTML(variant.name || '')}" placeholder="مثال: أسود"></label>
    <label>الباركود<input name="variantBarcode" required value="${escapeHTML(variant.barcode || generateBarcode())}"></label>
    <label>الكمية<input name="variantStock" type="number" min="0" step="1" required value="${Number(variant.stock || 0)}"></label>
    <label>سعر بيع خاص (اختياري)<input name="variantPrice" type="number" min="0" step=".01" value="${price}"></label>
    <button class="icon-action" type="button" data-modal-action="variant-barcode" aria-label="توليد باركود للمتغير">↻</button>
    <button class="icon-action" type="button" data-modal-action="remove-variant" aria-label="حذف المتغير">×</button>
  </div>`;
}
async function renderReports() {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  const from = document.getElementById('report-from')?.value || params.get('from') || dateInputValue(new Date(Date.now() - 29 * 86400000));
  const to = document.getElementById('report-to')?.value || params.get('to') || today();
  const staleDays = Number(root.querySelector('#stale-days')?.value || 90);
  const reportUser = root.querySelector('#report-user')?.value || '';
  const reportMethod = root.querySelector('#report-method')?.value || '';
  const reportSaleCurrency = root.querySelector('#report-sale-currency')?.value || '';
  const data = await getReportData(from, to, settings.currencies, {
    user: reportUser,
    paymentMethod: reportMethod,
    currencyCode: reportSaleCurrency
  });
  const currencyProfit = money(data.profitBaseMinor);
  root.innerHTML = `${pageHead('التقارير', 'ملخص المبيعات والأرباح وحركة المخزون للفترة المحددة.', '<button class="button secondary" data-action="print">طباعة / PDF</button>')}
    <section class="panel glass"><div class="filter-row"><label>من <input id="report-from" type="date" value="${escapeHTML(from)}"></label><label>إلى <input id="report-to" type="date" value="${escapeHTML(to)}"></label><label>عملة العرض <select id="report-currency" class="field-control">${currencies().map(item => `<option value="${escapeHTML(item.code)}">${escapeHTML(item.code)}</option>`).join('')}</select></label><label>عملة الفاتورة <select id="report-sale-currency" class="field-control"><option value="">كل العملات</option>${currencies().map(item => `<option value="${escapeHTML(item.code)}" ${item.code === reportSaleCurrency ? 'selected' : ''}>${escapeHTML(item.code)}</option>`).join('')}</select></label><label>البائع <select id="report-user" class="field-control"><option value="">كل المستخدمين</option>${data.availableUsers.map(user => `<option value="${escapeHTML(user.id)}" ${user.id === reportUser ? 'selected' : ''}>${escapeHTML(user.name)}</option>`).join('')}</select></label><label>طريقة الدفع <select id="report-method" class="field-control"><option value="">كل الطرق</option>${Object.entries(methods).map(([code, name]) => `<option value="${escapeHTML(code)}" ${code === reportMethod ? 'selected' : ''}>${escapeHTML(name)}</option>`).join('')}</select></label><span class="muted">سعر التحويل الحالي: 1 ${escapeHTML(currency().code)} = ${escapeHTML(String(currency().rate))} د.إ</span></div></section>
    <div class="report-kpis"><div>إجمالي المبيعات<b>${money(data.revenueBaseMinor)}</b></div><div>تكلفة البضاعة المباعة<b>${money(data.costBaseMinor)}</b></div><div>المصروفات<b>${money(data.expenseBaseMinor)}</b></div><div>فروقات إعادة التقييم<b>${money(data.fxGainBaseMinor)}</b></div><div>صافي الربح<b>${currencyProfit}</b></div></div>
    <div class="grid two-col" style="margin-top:15px"><section class="panel glass"><div class="panel-title"><h2>المبيعات اليومية</h2><small>بالدرهم الإماراتي</small></div><div class="chart-wrap">${makeLineChart(data.daily)}</div></section><section class="panel glass"><div class="panel-title"><h2>الأكثر مبيعاً</h2><small>عدد الوحدات</small></div><div class="chart-wrap">${makeBars(data.best)}</div></section></div>
    <section class="panel glass"><div class="panel-title"><h2>فواتير الفترة</h2><span class="muted">${data.invoices.length} فاتورة</span></div>${renderRecent(data.invoices.slice(0, 100))}</section>
    <section class="panel glass"><div class="panel-title"><h2>حركة المخزون</h2><small>آخر 100 حركة</small></div>${renderMovementTable(data.movements.slice(-100).reverse())}</section>`;
  root.insertAdjacentHTML('beforeend', `<div class="grid two-col"><section class="panel glass"><div class="panel-title"><h2>أداء المستخدمين</h2></div>${renderTotalsTable(data.employeeTotals, 'المستخدم', 'المبيعات')}</section><section class="panel glass"><div class="panel-title"><h2>المبيعات حسب طريقة الدفع</h2></div>${renderTotalsTable(data.paymentCounts.map(([code, value]) => [methods[code] || code, value]), 'طريقة الدفع', 'المبيعات')}</section></div>
    <section class="panel glass"><div class="panel-title"><h2>المبيعات حسب العملة</h2></div>${renderCurrencySales(data.currencyTotals)}</section>
    <section class="panel glass"><div class="panel-title"><h2>أرصدة الخزينة وإعادة التقييم</h2><small>الصندوق حسب طريقة الدفع والعملة</small></div>${renderCashTable(data.cashBalances)}</section>
    <section class="panel glass"><div class="panel-title"><h2>الإقفال اليومي للخزينة</h2><small>الرصيد التراكمي حتى نهاية كل يوم ضمن الفترة</small></div>${renderDailyCashTable(data.dailyCashClosing)}</section>
    <div class="grid two-col"><section class="panel glass"><div class="panel-title"><h2>الأكثر والأقل مبيعاً</h2><small>ضمن الفلاتر المحددة</small></div>${renderProductSales(data.products, data.invoices)}</section>
    <section class="panel glass"><div class="panel-title"><h2>المخزون الراكد</h2><label>لم يُبع منذ <input id="stale-days" type="number" min="1" step="1" value="${staleDays}" style="width:80px"> يوماً</label></div>${renderStagnantInventory(data.products, data.productSales, staleDays)}</section></div>
    <section class="panel glass"><div class="panel-title"><h2>المخزون الحالي</h2></div>${renderInventoryTable(data.products)}</section>`);
  document.getElementById('report-currency').value = displayCurrency;
  drawCharts(data.daily, data.best);
}
function renderMovementTable(movements) {
  if (!movements.length) return '<div class="empty-state">لا توجد حركات مخزون مسجلة.</div>';
  return `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>التاريخ</th><th>الصنف</th><th>الحركة</th><th>الكمية</th><th>المرجع</th><th>المستخدم</th></tr></thead><tbody>${movements.map(row => `<tr><td data-label="التاريخ">${new Date(row.createdAt).toLocaleString('ar')}</td><td data-label="الصنف">${escapeHTML(row.productName)}</td><td data-label="الحركة">${row.type === 'sale' ? 'بيع' : 'استلام'}</td><td data-label="الكمية">${row.quantity > 0 ? '+' : ''}${row.quantity}</td><td data-label="المرجع">${escapeHTML(row.reference || '—')}</td><td data-label="المستخدم">${escapeHTML(row.user || '—')}</td></tr>`).join('')}</tbody></table></div>`;
}
function renderTotalsTable(rows, firstHeading, secondHeading) {
  if (!rows.length) return '<div class="empty-state">لا توجد بيانات للفترة المحددة.</div>';
  return `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>${firstHeading}</th><th>${secondHeading}</th></tr></thead><tbody>${rows.map(([label, amount]) => `<tr><td data-label="${firstHeading}">${escapeHTML(label)}</td><td data-label="${secondHeading}">${money(amount)}</td></tr>`).join('')}</tbody></table></div>`;
}
function renderCurrencySales(rows) {
  if (!rows.length) return '<div class="empty-state">لا توجد مبيعات في الفترة المحددة.</div>';
  return `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>العملة</th><th>المبيعات بعملة الفاتورة</th><th>المكافئ بالدرهم</th><th>سعر الصرف الحالي</th></tr></thead><tbody>${rows.map(([code, value]) => {
    const item = currencyByCode(settings.currencies, code);
    return `<tr><td data-label="العملة">${escapeHTML(item.name)} (${escapeHTML(code)})</td><td data-label="المبيعات">${formatMinor(value.amountMinor, item)}</td><td data-label="المكافئ">${money(value.baseMinor)}</td><td data-label="السعر">${escapeHTML(String(item.rate))} د.إ</td></tr>`;
  }).join('')}</tbody></table></div>`;
}
function renderCashTable(rows) {
  if (!rows.length) return '<div class="empty-state">لا توجد حركة خزينة.</div>';
  return `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>الصندوق</th><th>العملة</th><th>الرصيد</th><th>القيمة الدفترية بالدرهم</th><th>إعادة التقييم</th></tr></thead><tbody>${rows.map(row => {
    const item = currencyByCode(settings.currencies, row.currency);
    const evaluated = toBaseMinor(row.amountMinor, item);
    return `<tr><td data-label="الصندوق">${methods[row.method] || escapeHTML(row.method)}</td><td data-label="العملة">${escapeHTML(row.currency)}</td><td data-label="الرصيد">${formatMinor(row.amountMinor, item)}</td><td data-label="القيمة الدفترية">${money(row.bookBaseMinor)}</td><td data-label="إعادة التقييم">${money(evaluated - row.bookBaseMinor)}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}
function renderDailyCashTable(rows) {
  if (!rows.length) return '<div class="empty-state">لا توجد حركات خزينة ضمن الفترة المحددة.</div>';
  return `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>التاريخ</th><th>الصندوق</th><th>العملة</th><th>الرصيد الختامي</th></tr></thead><tbody>${rows.map(row => {
    const item = currencyByCode(settings.currencies, row.currency);
    return `<tr><td data-label="التاريخ">${new Date(`${row.date}T12:00:00`).toLocaleDateString('ar')}</td><td data-label="الصندوق">${escapeHTML(methods[row.method] || row.method)}</td><td data-label="العملة">${escapeHTML(row.currency)}</td><td data-label="الرصيد">${formatMinor(row.closingMinor, item)}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}
function renderInventoryTable(items) {
  if (!items.length) return '<div class="empty-state">لا توجد منتجات في المخزون.</div>';
  return `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>الصنف</th><th>التصنيف</th><th>الكمية</th><th>حد التنبيه</th><th>قيمة المخزون بسعر الشراء</th></tr></thead><tbody>${items.map(item => `<tr><td data-label="الصنف">${escapeHTML(item.name)}</td><td data-label="التصنيف">${escapeHTML(item.category || 'عام')}</td><td data-label="الكمية">${item.stock}</td><td data-label="حد التنبيه">${item.minStock}</td><td data-label="القيمة">${money((item.purchaseBaseMinor || 0) * item.stock)}</td></tr>`).join('')}</tbody></table></div>`;
}
function renderProductSales(items, invoices) {
  const sales = new Map();
  for (const invoice of invoices) for (const line of invoice.items) {
    const item = sales.get(line.productId) || { name: line.productName || line.name, quantity: 0 };
    item.quantity += line.quantity;
    sales.set(line.productId, item);
  }
  const rows = items.map(item => ({ name: item.name, quantity: sales.get(item.id)?.quantity || 0 }))
    .sort((a, b) => b.quantity - a.quantity);
  const rendered = rows.slice(0, 10).map(row => `<tr><td data-label="الصنف">${escapeHTML(row.name)}</td><td data-label="الكمية">${row.quantity}</td></tr>`);
  const least = [...rows].sort((a, b) => a.quantity - b.quantity).slice(0, 10)
    .map(row => `<tr><td data-label="الصنف">${escapeHTML(row.name)}</td><td data-label="الكمية">${row.quantity}</td></tr>`);
  return `<div class="grid two-col"><div><h3>الأكثر مبيعاً</h3>${renderSimpleRows(rendered, 'الصنف', 'الوحدات')}</div><div><h3>الأقل مبيعاً</h3>${renderSimpleRows(least, 'الصنف', 'الوحدات')}</div></div>`;
}
function renderSimpleRows(rows, first, second) {
  return rows.length ? `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>${first}</th><th>${second}</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>` : '<div class="empty-state">لا توجد بيانات للفترة المحددة.</div>';
}
function renderStagnantInventory(items, sales, days) {
  const lastSoldByProduct = new Map(sales);
  const threshold = Math.max(1, Number.isInteger(days) ? days : 90) * 86400000;
  const now = Date.now();
  const stale = items.map(item => ({ item, lastSoldAt: lastSoldByProduct.get(item.id)?.lastSoldAt || '' }))
    .filter(row => !row.lastSoldAt || now - new Date(row.lastSoldAt).getTime() >= threshold)
    .sort((a, b) => (a.lastSoldAt || '').localeCompare(b.lastSoldAt || ''));
  if (!stale.length) return '<div class="empty-state">لا توجد أصناف راكدة ضمن المدة المحددة.</div>';
  return `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>الصنف</th><th>الكمية</th><th>آخر بيع</th><th>القيمة بسعر الشراء</th></tr></thead><tbody>${stale.map(({ item, lastSoldAt }) => `<tr><td data-label="الصنف">${escapeHTML(item.name)}</td><td data-label="الكمية">${item.stock}</td><td data-label="آخر بيع">${lastSoldAt ? new Date(lastSoldAt).toLocaleDateString('ar') : 'لم يُبع'}</td><td data-label="القيمة">${money((item.purchaseBaseMinor || 0) * item.stock)}</td></tr>`).join('')}</tbody></table></div>`;
}
async function renderExpenses() {
  const expenses = await listExpenses();
  root.innerHTML = `${pageHead('المصروفات', 'سجّل المصروفات لتظهر ضمن حساب صافي الربح.', '<button class="button primary" data-action="new-expense">＋ تسجيل مصروف</button>')}
    <section class="panel glass"><div class="panel-title"><h2>سجل المصروفات</h2><span class="muted">${expenses.length} مصروف</span></div>${expenses.length ? `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>التاريخ</th><th>البند</th><th>التصنيف</th><th>المبلغ</th><th>المستخدم</th></tr></thead><tbody>${expenses.map(row => `<tr><td data-label="التاريخ">${new Date(row.date).toLocaleDateString('ar')}</td><td data-label="البند">${escapeHTML(row.title)}</td><td data-label="التصنيف">${escapeHTML(row.category || 'عام')}</td><td data-label="المبلغ">${formatMinor(row.amountMinor, currencyByCode(settings.currencies, row.currency))}</td><td data-label="المستخدم">${escapeHTML(row.user || '—')}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state">لم تُسجل مصروفات بعد.</div>'}</section>`;
}
function expenseForm() {
  if (getState().user.role !== 'admin') throw new Error('إدارة المصروفات متاحة لمدير النظام فقط.');
  const options = currencies().map(item => `<option value="${escapeHTML(item.code)}">${escapeHTML(item.code)}</option>`).join('');
  openModal('تسجيل مصروف', `<form class="form-grid"><label>بند المصروف<input name="title" required placeholder="مثال: إيجار المحل"></label><label>التصنيف<input name="category" placeholder="تشغيل"></label><label>المبلغ<input name="amount" type="number" min="0.01" step="0.01" required></label><label>العملة<select name="currency" class="field-control">${options}</select></label><label class="wide">التاريخ<input name="date" type="date" value="${today()}" required></label><div class="wide"><button class="button primary" type="submit">حفظ المصروف</button></div></form>`, async (form, close) => {
    const selected = currencyByCode(settings.currencies, String(form.get('currency')));
    const amountMinor = parseMinor(form.get('amount'), selected.decimals);
    const expense = await saveExpense({ title: String(form.get('title')), category: String(form.get('category') || 'عام'), amountMinor, currency: selected.code, amountBaseMinor: toBaseMinor(amountMinor, selected), user: getState().user.username, date: new Date(`${form.get('date')}T12:00:00`).toISOString() });
    await put('cashTransactions', { id: crypto.randomUUID(), expenseId: expense.id, createdAt: expense.date, currency: selected.code, amountMinor: -amountMinor, amountBaseMinor: -expense.amountBaseMinor, method: 'cash', user: getState().user.username, type: 'expense', rate: selected.rate });
    await recordAudit(getState().user, 'تسجيل مصروف', String(form.get('title')));
    close();
    await render();
    toast('تم تسجيل المصروف.');
  });
}
async function renderSettings() {
  settings = await getSettings();
  root.innerHTML = `${pageHead('الإعدادات', 'بيانات المنشأة والعملات والنسخ الاحتياطي.', '')}
    <div class="grid two-col"><section class="panel glass"><div class="panel-title"><h2>بيانات المنشأة</h2></div><form id="store-settings" class="form-grid"><label>اسم المنشأة<input name="name" value="${escapeHTML(settings.store.name)}"></label><label>رقم الهاتف<input name="phone" value="${escapeHTML(settings.store.phone || '')}"></label><label class="wide">العنوان<input name="address" value="${escapeHTML(settings.store.address || '')}"></label><label class="wide">شعار المنشأة<input name="logo" type="file" accept="image/*">${settings.store.logoDataUrl ? `<img class="settings-logo" src="${escapeHTML(settings.store.logoDataUrl)}" alt="الشعار الحالي">` : ''}</label><div class="wide"><button class="button primary" type="submit">حفظ البيانات</button></div></form></section>
    <section class="panel glass"><div class="panel-title"><h2>سياسة الخصومات</h2></div><form id="discount-settings" class="form-grid"><label>الحد الأقصى للمدير (%)<input name="admin" type="number" min="0" max="100" value="${escapeHTML(String(settings.maxDiscount.admin))}"></label><label>الحد الأقصى للمبيعات (%)<input name="sales" type="number" min="0" max="100" value="${escapeHTML(String(settings.maxDiscount.sales))}"></label><div class="wide"><button class="button primary" type="submit">حفظ الحدود</button></div></form></section></div>
    <section class="panel glass"><div class="panel-title"><h2>العملات وأسعار الصرف</h2><small>سعر بيع الصرف مقابل الدرهم الإماراتي</small><button class="button small secondary" data-action="add-currency">＋ إضافة عملة</button></div><div class="table-wrap"><table class="responsive-table"><thead><tr><th>العملة</th><th>الرمز</th><th>الخانات</th><th>سعر الصرف (د.إ)</th><th>الحالة</th><th>إجراء</th></tr></thead><tbody>${settings.currencies.map(item => `<tr><td data-label="العملة">${escapeHTML(item.name)} <b>${escapeHTML(item.code)}</b></td><td data-label="الرمز">${escapeHTML(item.symbol)}</td><td data-label="الخانات">${escapeHTML(String(item.decimals))}</td><td data-label="السعر">${item.code === 'AED' ? '1' : `<input class="rate-input field-control" type="number" min="0.000001" step="any" value="${escapeHTML(String(item.rate))}" data-code="${escapeHTML(item.code)}" aria-label="سعر ${escapeHTML(item.code)}">`}</td><td data-label="الحالة"><span class="status-pill ${item.enabled ? '' : 'warning'}">${item.enabled ? 'مفعلة' : 'معطلة'}</span></td><td data-label="إجراء">${item.code === 'AED' ? 'العملة الأساسية' : `<button class="button small secondary" data-action="save-rate" data-code="${escapeHTML(item.code)}">حفظ السعر</button> <button class="button small secondary" data-action="toggle-currency" data-code="${escapeHTML(item.code)}">${item.enabled ? 'تعطيل' : 'تفعيل'}</button> <button class="button small secondary" data-action="edit-currency" data-code="${escapeHTML(item.code)}">تعديل</button>`}</td></tr>`).join('')}</tbody></table></div><p class="muted">آخر تغييرات الصرف محفوظة في سجل العملات.</p></section>
    <section class="panel glass"><div class="panel-title"><h2>سجل تغييرات أسعار الصرف</h2></div>${await renderRateHistory()}</section>
    <section class="panel glass"><div class="panel-title"><h2>النسخ الاحتياطي والبيانات</h2></div><div class="toolbar"><button class="button secondary" data-action="export-backup">تصدير نسخة JSON</button><label class="button secondary" for="backup-file">استعادة نسخة JSON</label><input id="backup-file" class="hidden" type="file" accept="application/json"><button class="button secondary" data-action="load-demo">تحميل بيانات تجريبية</button><button class="button danger" data-action="clear-demo">مسح كل بيانات المتجر</button></div><p class="muted">نوصي بتنزيل نسخة احتياطية دورياً وحفظها خارج هذا الجهاز.</p></section>`;
}
async function renderRateHistory() {
  const history = (await all('fxHistory')).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 20);
  if (!history.length) return '<div class="empty-state">لا توجد تغييرات مسجلة بعد.</div>';
  return `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>التاريخ والوقت</th><th>العملة</th><th>السعر القديم</th><th>السعر الجديد</th><th>المستخدم</th></tr></thead><tbody>${history.map(row => `<tr><td data-label="التاريخ">${new Date(row.at).toLocaleString('ar')}</td><td data-label="العملة">${escapeHTML(row.code)}</td><td data-label="القديم">${escapeHTML(String(row.oldRate))}</td><td data-label="الجديد">${escapeHTML(String(row.newRate))}</td><td data-label="المستخدم">${escapeHTML(row.user)}</td></tr>`).join('')}</tbody></table></div>`;
}
async function renderAudit() {
  const rows = await listAudit();
  const query = root.querySelector('#audit-search')?.value?.trim().toLowerCase() || '';
  const filtered = rows.filter(row => `${row.user} ${row.action} ${row.details}`.toLowerCase().includes(query));
  root.innerHTML = `${pageHead('سجل العمليات', 'تتبع الأحداث التي نفذها مستخدمو النظام.', '')}<section class="panel glass"><div class="toolbar" style="margin-bottom:12px"><input id="audit-search" placeholder="ابحث في السجل..." value="${escapeHTML(query)}"><span class="muted">${filtered.length} عملية</span></div>${filtered.length ? `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>التاريخ</th><th>المستخدم</th><th>العملية</th><th>التفاصيل</th></tr></thead><tbody>${filtered.map(row => `<tr><td data-label="التاريخ">${new Date(row.at).toLocaleString('ar')}</td><td data-label="المستخدم">${escapeHTML(row.user)}</td><td data-label="العملية">${escapeHTML(row.action)}</td><td data-label="التفاصيل">${escapeHTML(row.details || '—')}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state">لا توجد عمليات مطابقة.</div>'}</section>`;
}
async function renderUsers() {
  const users = (await all('users')).sort((a, b) => a.username.localeCompare(b.username, 'ar'));
  root.innerHTML = `${pageHead('المستخدمون والصلاحيات', 'إدارة حسابات الدخول والأدوار وحالة المستخدم.', '<button class="button primary" data-action="new-user">＋ إضافة مستخدم</button>')}
    <section class="panel glass"><div class="panel-title"><h2>حسابات النظام</h2><span class="muted">${users.length} مستخدم</span></div>
    ${users.length ? `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>اسم المستخدم</th><th>الاسم الظاهر</th><th>الدور</th><th>الحالة</th><th>إجراءات</th></tr></thead><tbody>${users.map(user => `<tr><td data-label="اسم المستخدم">${escapeHTML(user.username)}</td><td data-label="الاسم الظاهر">${escapeHTML(user.displayName)}</td><td data-label="الدور">${user.role === 'admin' ? 'مدير النظام' : 'مدير المبيعات'}</td><td data-label="الحالة"><span class="status-pill ${user.active ? '' : 'warning'}">${user.active ? 'نشط' : 'معطل'}</span></td><td data-label="إجراءات"><button class="button small secondary" data-action="edit-user" data-id="${escapeHTML(user.id)}">تعديل</button> <button class="button small secondary" data-action="toggle-user" data-id="${escapeHTML(user.id)}" ${user.id === getState().user.username.toLowerCase() ? 'disabled title="لا يمكنك تعطيل حسابك الحالي"' : ''}>${user.active ? 'تعطيل' : 'تفعيل'}</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state">لا يوجد مستخدمون.</div>'}
    <p class="muted">مدير النظام لديه صلاحيات كاملة. مدير المبيعات يمكنه البيع وعرض المخزون والتقارير فقط.</p></section>`;
}
function userForm(user = null) {
  if (getState().user.role !== 'admin') throw new Error('إدارة المستخدمين متاحة لمدير النظام فقط.');
  const editing = Boolean(user);
  const self = editing && user.id === getState().user.username.toLowerCase();
  openModal(editing ? `تعديل المستخدم ${user.username}` : 'إضافة مستخدم', `<form class="form-grid">
    <label>اسم المستخدم<input name="username" required minlength="3" maxlength="32" value="${escapeHTML(user?.username || '')}" ${editing ? 'readonly' : ''}></label>
    <label>الاسم الظاهر<input name="displayName" required value="${escapeHTML(user?.displayName || '')}"></label>
    <label>الدور<select name="role" class="field-control" ${self ? 'disabled' : ''}><option value="admin" ${user?.role === 'admin' ? 'selected' : ''}>مدير النظام</option><option value="sales" ${user?.role === 'sales' ? 'selected' : ''}>مدير المبيعات</option></select></label>
    <label>كلمة المرور${editing ? ' الجديدة (اختياري)' : ''}<input name="password" type="password" autocomplete="new-password" ${editing ? '' : 'required'} minlength="6" ${editing ? 'placeholder="اتركها فارغة للإبقاء على الحالية"' : ''}></label>
    ${editing ? `<label class="wide"><input name="active" type="checkbox" ${user.active ? 'checked' : ''} ${self ? 'disabled' : ''}> الحساب نشط</label>` : ''}
    <div class="wide"><button class="button primary" type="submit">حفظ المستخدم</button></div></form>`, async (form, close) => {
    const currentUser = getState().user;
    const roleInput = document.querySelector('#modal-root [name="role"]');
    const activeInput = document.querySelector('#modal-root [name="active"]');
    if (self && (!user.active || !activeInput?.checked)) throw new Error('لا يمكن تعطيل حسابك الحالي.');
    const saved = await saveUser({
      id: user?.id,
      username: String(form.get('username') || ''),
      displayName: String(form.get('displayName') || ''),
      password: String(form.get('password') || ''),
      role: roleInput?.value || user?.role || 'sales',
      active: activeInput ? activeInput.checked : user?.active ?? true
    });
    await recordAudit(currentUser, editing ? 'تعديل مستخدم' : 'إضافة مستخدم', saved.username);
    if (saved.username.toLowerCase() === currentUser.username.toLowerCase()) {
      const { passwordHash, salt, ...safeUser } = saved;
      setState({ user: safeUser });
      sessionStorage.setItem('refd-user', JSON.stringify(safeUser));
      await showApp();
    }
    close();
    await renderUsers();
    toast('تم حفظ بيانات المستخدم.');
  });
}
function handleRootKeydown(event) {
  const card = event.target.closest?.('.product-card');
  if (!card || !['Enter', ' '].includes(event.key)) return;
  event.preventDefault();
  try { addToCart(card.dataset.id); }
  catch (error) { toast(error.message || 'تعذر إضافة الصنف.', 'error'); }
}
function handleInput(event) {
  if (event.target.id === 'pos-search') {
    const query = event.target.value.toLowerCase().trim();
    root.querySelectorAll('.product-card').forEach(card => { card.classList.toggle('hidden', !card.dataset.search.includes(query)); });
    const scanned = products.find(product => product.barcode === event.target.value.trim() || product.variants?.some(variant => variant.barcode === event.target.value.trim()));
    if (scanned && event.target.value.trim()) {
      const variant = scanned.variants?.find(item => item.barcode === event.target.value.trim());
      event.target.value = '';
      addToCart(scanned.id, variant?.barcode || '');
    }
  } else if (event.target.id === 'product-search') {
    const query = event.target.value.toLowerCase().trim();
    const rows = [...root.querySelectorAll('tbody tr')];
    rows.forEach(row => row.classList.toggle('hidden', !row.textContent.toLowerCase().includes(query)));
    const count = root.querySelector('#product-count');
    if (count) count.textContent = `${rows.filter(row => !row.classList.contains('hidden')).length} منتج`;
  } else if (event.target.id === 'audit-search') {
    const query = event.target.value.toLowerCase().trim();
    root.querySelectorAll('tbody tr').forEach(row => row.classList.toggle('hidden', !row.textContent.toLowerCase().includes(query)));
  } else if (event.target.id === 'received-amount') updateChangeLabel();
  else if (event.target.id === 'cart-discount') {
    const value = Number(event.target.value);
    if (cartDiscountMode === 'percent') cartDiscountPercent = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
    else {
      try { cartDiscountBaseMinor = toBaseMinor(parseMinor(event.target.value, currency().decimals), currency()); }
      catch { cartDiscountBaseMinor = 0; }
    }
    updateTotals();
  } else if (event.target.matches('[data-line-discount]')) {
    const line = cart.find(item => cartLineKey(item) === event.target.dataset.lineDiscount);
    if (!line) return;
    const percent = Number(event.target.value);
    line.discountPercent = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
    const lineAmount = event.target.closest('.cart-line')?.querySelector('.cart-line-amount');
    if (lineAmount) lineAmount.textContent = `${formatBaseAs(lineGrossBaseMinor(line) - lineDiscountBaseMinor(line), currency())} • ${lineAvailable(line)} متاح`;
    updateTotals();
  }
}
function updateTotals() {
  const subtotal = root.querySelector('#cart-subtotal');
  const total = root.querySelector('#cart-total');
  if (subtotal) subtotal.textContent = formatBaseAs(cartSubtotal(), currency());
  if (total) total.textContent = formatBaseAs(cartTotal(), currency());
  updateChangeLabel();
}
function updateChangeLabel() {
  const target = root.querySelector('#cart-change');
  if (!target) return;
  const received = safeNumber(root.querySelector('#received-amount')?.value);
  let receivedMinor = 0;
  try { receivedMinor = parseMinor(received, currency().decimals); } catch { receivedMinor = 0; }
  const dueMinor = fromBaseMinor(cartTotal(), currency());
  target.textContent = formatMinor(Math.max(0, receivedMinor - dueMinor), currency());
}
function handleChange(event) {
  if (event.target.id === 'pos-currency' || event.target.id === 'report-currency') {
    displayCurrency = event.target.value;
    setState({ displayCurrency });
    syncCurrencySelect();
    render();
  }
  if (['report-sale-currency', 'report-user', 'report-method'].includes(event.target.id)) render();
  if (event.target.id === 'payment-method') document.getElementById('payment-reference-label')?.classList.toggle('hidden', event.target.value === 'cash');
  if (event.target.id === 'cart-discount-type') {
    const discountableSubtotal = Math.max(0, cartSubtotal() - cartLineDiscountTotal());
    if (event.target.value === 'percent' && cartDiscountMode !== 'percent') {
      cartDiscountPercent = discountableSubtotal ? cartDiscountBaseMinor * 100 / discountableSubtotal : 0;
    } else if (event.target.value === 'amount' && cartDiscountMode === 'percent') {
      cartDiscountBaseMinor = Math.round(discountableSubtotal * cartDiscountPercent / 100);
    }
    cartDiscountMode = event.target.value;
    const input = root.querySelector('#cart-discount');
    if (input) input.value = cartDiscountInput();
    updateTotals();
  }
  if (['report-from', 'report-to', 'stale-days'].includes(event.target.id)) render();
  if (event.target.id === 'backup-file' && event.target.files?.[0]) importBackupFile(event.target.files[0]);
}
async function handleClick(event) {
  const modalAction = event.target.closest('[data-modal-action]');
  if (modalAction) {
    if (modalAction.dataset.modalAction === 'barcode') {
      const input = modalAction.closest('label').querySelector('input');
      input.value = generateBarcode();
    }
    if (modalAction.dataset.modalAction === 'close') document.getElementById('modal-root').replaceChildren();
    if (modalAction.dataset.modalAction === 'invoice-print') printInvoice();
    return;
  }
  const category = event.target.closest('[data-category]');
  if (category) { selectedCategory = category.dataset.category; renderPos(); return; }
  const button = event.target.closest('[data-action]');
  if (!button) {
    const route = event.target.closest('[data-view]');
    if (route) navigate(route.dataset.view);
    return;
  }
  const { action, id } = button.dataset;
  try {
    if (action === 'add-cart') addToCart(id);
    else if (action === 'cart-qty') changeCartQuantity(button.dataset.key, Number(button.dataset.step));
    else if (action === 'remove-cart') { cart = cart.filter(line => cartLineKey(line) !== button.dataset.key); renderPos(); }
    else if (action === 'clear-cart') { cart = []; cartDiscountBaseMinor = 0; cartDiscountPercent = 0; renderPos(); }
    else if (action === 'checkout') await checkout();
    else if (action === 'new-product') productForm();
    else if (action === 'edit-product') {
      if (getState().user.role !== 'admin') throw new Error('تعديل المنتجات متاح لمدير النظام فقط.');
      productForm(products.find(item => item.id === id));
    } else if (action === 'delete-product') await removeProduct(id);
    else if (action === 'receive-stock') {
      if (getState().user.role !== 'admin') throw new Error('استلام البضاعة متاح لمدير النظام فقط.');
      receiveStockForm();
    }
    else if (action === 'new-expense') expenseForm();
    else if (action === 'new-user') userForm();
    else if (action === 'edit-user') {
      if (getState().user.role !== 'admin') throw new Error('إدارة المستخدمين متاحة لمدير النظام فقط.');
      const user = (await all('users')).find(item => item.id === id);
      if (!user) throw new Error('المستخدم غير موجود.');
      userForm(user);
    } else if (action === 'toggle-user') {
      if (getState().user.role !== 'admin') throw new Error('إدارة المستخدمين متاحة لمدير النظام فقط.');
      const currentUser = getState().user;
      const user = (await all('users')).find(item => item.id === id);
      if (!user) throw new Error('المستخدم غير موجود.');
      if (user.username.toLowerCase() === currentUser.username.toLowerCase()) throw new Error('لا يمكنك تعطيل حسابك الحالي.');
      await saveUser({ ...user, password: '', active: !user.active });
      await recordAudit(currentUser, user.active ? 'تعطيل مستخدم' : 'تفعيل مستخدم', user.username);
      await renderUsers();
      toast(user.active ? 'تم تعطيل الحساب.' : 'تم تفعيل الحساب.');
    }
    else if (action === 'print') printPage();
    else if (action === 'export-backup') await backupNow();
    else if (action === 'load-demo') await seedDemo();
    else if (action === 'clear-demo') await resetAllData();
    else if (action === 'save-rate') await saveRate(button.dataset.code);
    else if (action === 'toggle-currency') await toggleCurrency(button.dataset.code);
    else if (action === 'edit-currency') editCurrency(button.dataset.code);
    else if (action === 'add-currency') editCurrency(null);
  } catch (error) { toast(error.message || 'تعذر إكمال العملية.', 'error'); }
}
function addToCart(id, variantBarcode = '') {
  const product = products.find(item => item.id === id);
  if (!product) throw new Error('المنتج غير موجود.');
  if (product.variants?.length && !variantBarcode) {
    openVariantSelector(product);
    return;
  }
  const variant = variantBarcode ? product.variants?.find(item => item.barcode === variantBarcode) : null;
  if (variantBarcode && !variant) throw new Error('متغير المنتج غير موجود.');
  const candidate = { product, variant, quantity: 1, discountPercent: 0 };
  const key = cartLineKey(candidate);
  const existing = cart.find(line => cartLineKey(line) === key);
  const available = variant ? variant.stock : product.stock;
  if (available < (existing?.quantity || 0) + 1) throw new Error(`الكمية المتاحة من "${product.name}${variant ? ` — ${variant.name}` : ''}" لا تكفي.`);
  if (existing) existing.quantity += 1;
  else cart.push(candidate);
  renderPos();
}
function openVariantSelector(product) {
  const options = product.variants.map(variant => `<button class="variant-choice" type="button" data-modal-action="choose-variant" data-product-id="${escapeHTML(product.id)}" data-barcode="${escapeHTML(variant.barcode)}" ${variant.stock < 1 ? 'disabled' : ''}><b>${escapeHTML(variant.name)}</b><span>${formatBaseAs(variant.priceBaseMinor ?? product.priceBaseMinor, currency())}</span><small>${variant.stock} متاح</small></button>`).join('');
  openModal(`اختر متغيراً — ${product.name}`, `<div class="variant-choice-list">${options || '<p class="empty-state">لا توجد متغيرات متاحة.</p>'}</div>`, async () => {});
}
function changeCartQuantity(key, amount) {
  const line = cart.find(item => cartLineKey(item) === key);
  if (!line) return;
  const next = line.quantity + amount;
  if (next > lineAvailable(line)) throw new Error(`المتاح من "${line.product.name}" هو ${lineAvailable(line)} فقط.`);
  if (next < 1) cart = cart.filter(item => cartLineKey(item) !== key);
  else line.quantity = next;
  renderPos();
}
async function checkout() {
  if (!cart.length) throw new Error('السلة فارغة.');
  const user = getState().user;
  const subtotal = cartSubtotal();
  const discount = cartDiscountBase();
  const maxPercent = settings.maxDiscount[user.role] ?? 0;
  if (subtotal && cartTotalDiscount() * 100 > subtotal * maxPercent) throw new Error(`الخصم يتجاوز الحد المسموح لدورك (${maxPercent}%).`);
  const selected = currency();
  const amountText = document.getElementById('received-amount')?.value;
  if (!amountText) throw new Error('أدخل المبلغ المستلم.');
  const invoice = await makeSale({
    cart, currency: selected, paymentMethod: document.getElementById('payment-method').value,
    paymentReference: document.getElementById('payment-reference')?.value || '',
    receivedMinor: parseMinor(amountText, selected.decimals), user,
    customerPhone: document.getElementById('customer-phone')?.value || '', discountBaseMinor: discount
  });
  await recordAudit(user, 'إتمام عملية بيع', invoice.number);
  cart = [];
  cartDiscountBaseMinor = 0;
  cartDiscountPercent = 0;
  await refreshProducts();
  renderPos();
  toast(`تم إتمام الفاتورة ${invoice.number}.`);
  showInvoice(invoice);
}
function showInvoice(invoice) {
  const store = settings.store;
  const currencySnapshot = invoice.currency;
  const html = `<article class="invoice-print" dir="rtl"><header>${store.logoDataUrl ? `<img class="invoice-logo" src="${escapeHTML(store.logoDataUrl)}" alt="شعار المنشأة">` : ''}<h1>${escapeHTML(store.name)}</h1><p>${escapeHTML(store.address || '')} ${escapeHTML(store.phone || '')}</p><hr><h2>فاتورة بيع</h2><p>رقم الفاتورة: ${escapeHTML(invoice.number)}　|　التاريخ: ${new Date(invoice.createdAt).toLocaleString('ar')}</p><p>البائع: ${escapeHTML(invoice.userName)}　|　العميل: ${escapeHTML(invoice.customerPhone || '—')}</p></header><table><thead><tr><th>الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>خصم السطر</th><th>الإجمالي</th></tr></thead><tbody>${invoice.items.map(item => `<tr><td>${escapeHTML(item.name)}</td><td>${escapeHTML(String(item.quantity))}</td><td>${formatBaseAs(item.unitPriceBaseMinor, currencySnapshot)}</td><td>${formatBaseAs(item.discountBaseMinor || 0, currencySnapshot)}</td><td>${formatBaseAs(item.lineTotalBaseMinor, currencySnapshot)}</td></tr>`).join('')}</tbody></table><p>الإجمالي قبل الخصم: ${formatBaseAs(invoice.subtotalBaseMinor, currencySnapshot)}</p><p>الخصم: ${formatBaseAs(invoice.discountBaseMinor, currencySnapshot)}</p><h2>الإجمالي: ${formatMinor(invoice.totalMinor, currencySnapshot)}</h2><p>طريقة الدفع: ${escapeHTML(String(methods[invoice.paymentMethod] || 'غير محدد'))}${invoice.paymentReference ? ` — رقم العملية ${escapeHTML(invoice.paymentReference)}` : ''}</p><p>سعر الصرف المثبّت: 1 ${escapeHTML(invoice.currency.code)} = ${escapeHTML(String(invoice.exchangeRate))} د.إ</p><p>المكافئ بالدرهم: ${formatMinor(invoice.totalBaseMinor, { code: 'AED', symbol: 'د.إ', decimals: 2, rate: 1 })}</p><p>المستلم: ${formatMinor(invoice.receivedMinor, currencySnapshot)}　|　الباقي: ${formatMinor(invoice.changeMinor, currencySnapshot)}</p><footer>شكراً لتسوقكم معنا</footer></article>`;
  const waText = encodeURIComponent(`${store.name} — فاتورة ${invoice.number}\n${invoice.items.map(item => `${item.name} × ${item.quantity}`).join('\n')}\nالإجمالي: ${formatMinor(invoice.totalMinor, currencySnapshot)}\nسعر الصرف المثبت: 1 ${invoice.currency.code} = ${invoice.exchangeRate} د.إ`);
  const phone = invoice.customerPhone.replace(/\D/g, '');
  const whatsapp = phone ? `<a class="button secondary" href="https://wa.me/${encodeURIComponent(phone)}?text=${waText}" target="_blank" rel="noopener">إرسال عبر واتساب</a>` : '';
  const preview = `<div class="invoice-preview"><b>${escapeHTML(invoice.number)}</b><p>الإجمالي: ${formatMinor(invoice.totalMinor, currencySnapshot)}</p><p>سعر الصرف المثبّت: 1 ${escapeHTML(invoice.currency.code)} = ${escapeHTML(String(invoice.exchangeRate))} د.إ</p><p>${invoice.items.map(item => `${escapeHTML(item.name)} × ${escapeHTML(String(item.quantity))}`).join('　•　')}</p></div>`;
  openModal('تمت عملية البيع', `${preview}${html}<div class="toolbar no-print"><button class="button primary" data-modal-action="invoice-print">طباعة الفاتورة</button>${whatsapp}<button class="button secondary" data-modal-action="close">إغلاق</button></div>`, async () => {});
}
async function removeProduct(id) {
  if (getState().user.role !== 'admin') throw new Error('حذف المنتجات متاح لمدير النظام فقط.');
  const product = products.find(item => item.id === id);
  if (!product || !confirm(`هل تريد حذف "${product.name}"؟`)) return;
  await deleteProduct(id);
  await recordAudit(getState().user, 'حذف منتج', product.name);
  await refreshProducts();
  await render();
  toast('تم حذف المنتج.');
}
function receiveStockForm() {
  if (!products.length) throw new Error('أضف منتجاً قبل استلام البضاعة.');
  const options = products.flatMap(item => item.variants?.length
    ? item.variants.map(variant => ({ item, variant }))
    : [{ item, variant: null }]);
  openModal('استلام بضاعة', `<form class="form-grid"><label class="wide">الصنف / المتغير<select name="product" class="field-control">${options.map(({ item, variant }) => `<option value="${escapeHTML(JSON.stringify({ productId: item.id, variantBarcode: variant?.barcode || '' }))}">${escapeHTML(item.name)}${variant ? ` — ${escapeHTML(variant.name)}` : ''} — المتاح ${variant ? variant.stock : item.stock}</option>`).join('')}</select></label><label>الكمية المستلمة<input name="quantity" type="number" min="1" step="1" required></label><label>سعر الشراء الجديد للوحدة (د.إ)<input name="purchase" type="number" min="0" step=".01"></label><div class="wide"><button class="button primary" type="submit">تأكيد الاستلام</button></div></form>`, async (form, close) => {
    let choice;
    try { choice = JSON.parse(String(form.get('product') || '{}')); }
    catch { throw new Error('اختر صنفاً صالحاً للاستلام.'); }
    const item = products.find(product => product.id === choice.productId);
    const variant = choice.variantBarcode ? item?.variants?.find(entry => entry.barcode === choice.variantBarcode) : null;
    const quantity = Number(form.get('quantity'));
    if (!item || (choice.variantBarcode && !variant) || !Number.isInteger(quantity) || quantity <= 0) throw new Error('أدخل كمية صحيحة واختر متغيراً صالحاً.');
    if (variant) variant.stock += quantity;
    else item.stock += quantity;
    if (form.get('purchase')) {
      item.purchaseBaseMinor = parseMinor(form.get('purchase'));
      item.priceBaseMinor = Math.round(item.purchaseBaseMinor * (1 + Number(item.profitPercent || 0) / 100));
    }
    await saveProduct(item);
    const label = variant ? `${item.name} — ${variant.name}` : item.name;
    await put('movements', { id: crypto.randomUUID(), productId: item.id, productName: label, quantity, type: 'receive', reference: 'استلام بضاعة', createdAt: new Date().toISOString(), user: getState().user.username });
    await recordAudit(getState().user, 'استلام بضاعة', `${label} × ${quantity}`);
    close();
    await refreshProducts();
    await render();
    toast('تم تحديث المخزون.');
  });
}
function printInvoice() {
  const invoice = document.querySelector('#modal-root .invoice-print');
  if (!invoice) return;
  const layer = document.createElement('div');
  layer.id = 'print-layer';
  layer.innerHTML = invoice.outerHTML;
  document.body.append(layer);
  window.addEventListener('afterprint', () => layer.remove(), { once: true });
  window.print();
  window.setTimeout(() => layer.remove(), 1500);
}
async function saveRate(code) {
  if (getState().user.role !== 'admin') throw new Error('تغيير سعر الصرف متاح لمدير النظام فقط.');
  const item = settings.currencies.find(entry => entry.code === code);
  const input = root.querySelector(`.rate-input[data-code="${CSS.escape(code)}"]`);
  const next = Number(input?.value);
  if (!item || !Number.isFinite(next) || next <= 0) throw new Error('أدخل سعر صرف موجباً وصحيحاً.');
  const oldRate = item.rate;
  item.rate = next;
  await saveSettings(settings);
  if (oldRate !== next) {
    await put('fxHistory', { id: crypto.randomUUID(), code, oldRate, newRate: next, at: new Date().toISOString(), user: getState().user.username });
    await recordAudit(getState().user, 'تغيير سعر صرف', `${code}: ${oldRate} ← ${next}`);
  }
  syncCurrencySelect();
  await renderSettings();
  toast(oldRate === next ? 'لم يتغير سعر الصرف.' : `تم تحديث سعر ${code}.`);
}
async function toggleCurrency(code) {
  if (getState().user.role !== 'admin') throw new Error('تعديل العملات متاح لمدير النظام فقط.');
  const item = settings.currencies.find(entry => entry.code === code);
  if (!item || item.code === 'AED') throw new Error('لا يمكن تعطيل العملة الأساسية.');
  item.enabled = !item.enabled;
  await saveSettings(settings);
  await recordAudit(getState().user, item.enabled ? 'تفعيل عملة' : 'تعطيل عملة', code);
  if (!item.enabled && displayCurrency === code) displayCurrency = 'AED';
  syncCurrencySelect();
  await renderSettings();
}
function editCurrency(code) {
  if (getState().user.role !== 'admin') throw new Error('إدارة العملات متاحة لمدير النظام فقط.');
  const existing = settings.currencies.find(item => item.code === code);
  const currencyItem = existing || { code: '', name: '', symbol: '', decimals: 2, rate: 1, enabled: true };
  openModal(existing ? `تعديل ${existing.code}` : 'إضافة عملة', `<form class="form-grid"><label>رمز العملة (أحرف لاتينية)<input name="code" maxlength="5" required value="${escapeHTML(currencyItem.code)}" ${existing ? 'readonly' : ''}></label><label>اسم العملة<input name="name" required value="${escapeHTML(currencyItem.name)}"></label><label>الرمز<input name="symbol" required value="${escapeHTML(currencyItem.symbol)}"></label><label>الخانات العشرية<input name="decimals" type="number" min="0" max="4" value="${currencyItem.decimals}" required></label>${!existing ? '<label class="wide">سعر الصرف مقابل الدرهم الإماراتي<input name="rate" type="number" min="0.000001" step="any" value="1" required></label>' : ''}<div class="wide"><button class="button primary" type="submit">حفظ العملة</button></div></form>`, async (form, close) => {
    const formCode = String(form.get('code')).trim().toUpperCase();
    const decimals = Number(form.get('decimals'));
    if (!/^[A-Z]{3,5}$/.test(formCode) || !Number.isInteger(decimals) || decimals < 0 || decimals > 4) throw new Error('تحقق من رمز العملة وعدد الخانات (0 إلى 4).');
    const duplicate = settings.currencies.find(item => item.code === formCode && item.code !== code);
    if (duplicate) throw new Error('رمز العملة مستخدم مسبقاً.');
    const updated = { ...currencyItem, code: formCode, name: String(form.get('name')).trim(), symbol: String(form.get('symbol')).trim(), decimals, rate: existing ? existing.rate : Number(form.get('rate')), enabled: true };
    if (!updated.name || !updated.symbol || !(updated.rate > 0)) throw new Error('أكمل جميع بيانات العملة بسعر صرف موجب.');
    if (existing) settings.currencies = settings.currencies.map(item => item.code === code ? updated : item);
    else settings.currencies.push(updated);
    await saveSettings(settings);
    await recordAudit(getState().user, existing ? 'تعديل عملة' : 'إضافة عملة', formCode);
    close();
    syncCurrencySelect();
    await renderSettings();
    toast('تم حفظ بيانات العملة.');
  });
}
async function handleSubmit(event) {
  if (event.target.id === 'store-settings') {
    event.preventDefault();
    if (getState().user.role !== 'admin') { toast('تعديل بيانات المنشأة متاح لمدير النظام فقط.', 'error'); return; }
    const form = new FormData(event.target);
    const logoDataUrl = await compressImageFile(form.get('logo'), 512) || settings.store.logoDataUrl || '';
    settings.store = { name: String(form.get('name')).trim() || 'متجر فادي', phone: String(form.get('phone') || '').trim(), address: String(form.get('address') || '').trim(), logoDataUrl };
    await saveSettings(settings);
    await recordAudit(getState().user, 'تعديل بيانات المنشأة');
    toast('تم حفظ بيانات المنشأة.');
  } else if (event.target.id === 'discount-settings') {
    event.preventDefault();
    if (getState().user.role !== 'admin') { toast('تعديل سياسة الخصومات متاح لمدير النظام فقط.', 'error'); return; }
    const form = new FormData(event.target);
    const admin = Number(form.get('admin'));
    const sales = Number(form.get('sales'));
    if (![admin, sales].every(value => Number.isFinite(value) && value >= 0 && value <= 100)) { toast('الخصم يجب أن يكون بين 0 و100%.', 'error'); return; }
    settings.maxDiscount = { admin, sales };
    await saveSettings(settings);
    await recordAudit(getState().user, 'تعديل حدود الخصم', `المدير ${admin}%، المبيعات ${sales}%`);
    toast('تم حفظ حدود الخصم.');
  }
}
async function backupNow() {
  await exportBackup();
  localStorage.setItem('refd-last-backup', String(Date.now()));
  await recordAudit(getState().user, 'تصدير نسخة احتياطية');
  toast('تم تجهيز النسخة الاحتياطية.');
}
async function importBackupFile(file) {
  try {
    if (!confirm('ستُستبدل جميع بيانات هذا الجهاز بمحتويات الملف. هل تريد المتابعة؟')) return;
    await importBackup(file);
    localStorage.setItem('refd-last-backup', String(Date.now()));
    settings = await getSettings();
    await refreshProducts();
    await recordAudit(getState().user, 'استعادة نسخة احتياطية');
    await render();
    toast('تمت استعادة النسخة الاحتياطية.');
  } catch (error) { toast(error.message || 'تعذرت استعادة النسخة.', 'error'); }
}
async function resetAllData() {
  if (getState().user.role !== 'admin') throw new Error('تصفير البيانات متاح لمدير النظام فقط.');
  if (!confirm('سيتم حذف جميع المنتجات والفواتير والمصروفات والسجلات. هل تريد المتابعة؟')) return;
  if (!confirm('تأكيد أخير: لا يمكن التراجع عن حذف البيانات. هل أنت متأكد؟')) return;
  for (const store of ['products', 'invoices', 'expenses', 'audit', 'fxHistory', 'movements', 'cashTransactions', 'settings', 'users']) await clear(store);
  await ensureDemoUsers();
  settings = await getSettings();
  await recordAudit(getState().user, 'تصفير بيانات المتجر');
  await refreshProducts();
  cart = [];
  await render();
  toast('تم تصفير بيانات المتجر.');
}
async function seedDemo() {
  if (getState().user.role !== 'admin') throw new Error('تحميل البيانات التجريبية متاح لمدير النظام فقط.');
  const existing = await all('products');
  if (existing.length) throw new Error('توجد منتجات بالفعل. امسح بيانات المتجر أولاً قبل تحميل الديمو لتجنب خلطها ببياناتك.');
  const categories = ['الألواح الشمسية', 'العاكسات', 'البطاريات', 'منظمات الشحن', 'الكابلات والتوصيلات', 'ملحقات الطاقة'];
  const demoProducts = [
    ['لوح شمسي أحادي 550 واط', 520, 420, 'الألواح الشمسية', '☀️', 'قطعة'],
    ['لوح شمسي أحادي 450 واط', 435, 350, 'الألواح الشمسية', '☀️', 'قطعة'],
    ['لوح شمسي 200 واط', 220, 170, 'الألواح الشمسية', '☀️', 'قطعة'],
    ['عاكس هجين 5 كيلوواط', 2650, 2100, 'العاكسات', '⚡', 'قطعة'],
    ['عاكس هجين 3 كيلوواط', 1750, 1400, 'العاكسات', '⚡', 'قطعة'],
    ['عاكس خارج الشبكة 1 كيلوواط', 550, 420, 'العاكسات', '⚡', 'قطعة'],
    ['بطارية ليثيوم 5.12 كيلوواط ساعي', 5800, 4700, 'البطاريات', '🔋', 'قطعة'],
    ['بطارية ليثيوم 2.56 كيلوواط ساعي', 3150, 2500, 'البطاريات', '🔋', 'قطعة'],
    ['بطارية جل 200 أمبير', 1380, 1100, 'البطاريات', '🔋', 'قطعة'],
    ['بطارية جل 100 أمبير', 830, 650, 'البطاريات', '🔋', 'قطعة'],
    ['منظم شحن MPPT 60 أمبير', 475, 360, 'منظمات الشحن', '⚙️', 'قطعة'],
    ['منظم شحن MPPT 40 أمبير', 335, 250, 'منظمات الشحن', '⚙️', 'قطعة'],
    ['منظم شحن PWM 30 أمبير', 85, 60, 'منظمات الشحن', '⚙️', 'قطعة'],
    ['كابل شمسي 6 مم²', 5, 3.5, 'الكابلات والتوصيلات', '🔌', 'متر'],
    ['كابل شمسي 4 مم²', 3.75, 2.5, 'الكابلات والتوصيلات', '🔌', 'متر'],
    ['قاطع تيار مستمر 32 أمبير', 50, 35, 'ملحقات الطاقة', '🔧', 'قطعة'],
    ['قاطع تيار مستمر 63 أمبير', 78, 55, 'ملحقات الطاقة', '🔧', 'قطعة'],
    ['قاطع تيار متردد 32 أمبير', 45, 30, 'ملحقات الطاقة', '🔧', 'قطعة'],
    ['موصل MC4 (زوج)', 12, 8, 'الكابلات والتوصيلات', '🔌', 'زوج'],
    ['موصل شمسي فرعي Y', 28, 18, 'الكابلات والتوصيلات', '🔌', 'قطعة'],
    ['هيكل تثبيت لوح شمسي', 100, 70, 'ملحقات الطاقة', '🛠️', 'قطعة'],
    ['قضيب تأريض نحاسي', 65, 45, 'ملحقات الطاقة', '🔩', 'قطعة'],
    ['كابل تأريض', 8, 5, 'الكابلات والتوصيلات', '🔌', 'متر'],
    ['صندوق تجميع تيار مستمر', 250, 180, 'ملحقات الطاقة', '📦', 'قطعة'],
    ['مفتاح عزل تيار مستمر', 95, 70, 'ملحقات الطاقة', '🔧', 'قطعة'],
    ['مانع صواعق تيار مستمر', 90, 65, 'ملحقات الطاقة', '⚡', 'قطعة'],
    ['شاحن بطارية ذكي', 380, 290, 'البطاريات', '🔋', 'قطعة'],
    ['مراقب نظام شمسي واي فاي', 300, 220, 'ملحقات الطاقة', '📶', 'قطعة'],
    ['مصباح شمسي جداري', 79, 55, 'ملحقات الطاقة', '💡', 'قطعة'],
    ['كشاف شمسي 200 واط', 245, 180, 'ملحقات الطاقة', '💡', 'قطعة']
  ];
  const demoProductsWithIds = demoProducts.map(([name, price, cost, category, emoji, unit], index) => {
    const variants = index === 13 ? [{ name: 'أحمر', barcode: '6290000000014-R', stock: 20 }, { name: 'أسود', barcode: '6290000000014-B', stock: 18 }] : [];
    return {
      id: `demo-product-${index + 1}-${crypto.randomUUID().slice(0, 5)}`, name,
      category: category || categories[index % categories.length], barcode: `629${String(index + 1).padStart(10, '0')}`,
      priceBaseMinor: Math.round(price * 100), purchaseBaseMinor: Math.round(cost * 100),
      profitPercent: Math.round((price / cost - 1) * 10000) / 100,
      stock: variants.length ? variants.reduce((sum, variant) => sum + variant.stock, 0) : 80 + (index % 8) * 12,
      minStock: 8 + index % 5, unit, emoji, variants
    };
  });
  for (const product of demoProductsWithIds) await put('products', product);
  let rates = settings.currencies.find(item => item.code === 'USD')?.rate || 3.6725;
  for (let dayOffset = 59; dayOffset >= 0; dayOffset--) {
    const date = new Date();
    date.setDate(date.getDate() - dayOffset);
    date.setHours(12, 0, 0, 0);
    if (dayOffset % 10 === 0) {
      const old = rates;
      rates = Math.round((rates + (Math.random() * .02 - .01)) * 10000) / 10000;
      await put('fxHistory', { id: crypto.randomUUID(), code: 'USD', oldRate: old, newRate: rates, at: date.toISOString(), user: 'admin' });
    }
    const count = 1 + (dayOffset % 3 === 0 ? 1 : 0);
    for (let n = 0; n < count; n++) {
      const selectedProducts = [demoProductsWithIds[(dayOffset * 3 + n * 5) % demoProductsWithIds.length], demoProductsWithIds[(dayOffset * 7 + n * 2 + 9) % demoProductsWithIds.length]];
      const invoiceCurrency = settings.currencies[(dayOffset + n) % settings.currencies.length];
      const snapshotRate = invoiceCurrency.code === 'USD' ? rates : invoiceCurrency.rate;
      const lineItems = selectedProducts.map(product => {
        const quantity = 1 + (dayOffset + n) % 3;
        const variant = product.variants?.length ? product.variants[(dayOffset + n) % product.variants.length] : null;
        product.stock -= quantity;
        if (variant) variant.stock -= quantity;
        const unitPriceBaseMinor = variant?.priceBaseMinor ?? product.priceBaseMinor;
        return { productId: product.id, productName: product.name, variantName: variant?.name || '', variantBarcode: variant?.barcode || '', name: variant ? `${product.name} — ${variant.name}` : product.name, barcode: variant?.barcode || product.barcode, quantity, unitPriceBaseMinor, costBaseMinor: product.purchaseBaseMinor, lineTotalBaseMinor: unitPriceBaseMinor * quantity, discountPercent: 0 };
      });
      const totalBaseMinor = lineItems.reduce((sum, item) => sum + item.lineTotalBaseMinor, 0);
      const discountBaseMinor = dayOffset % 9 === 0 ? Math.round(totalBaseMinor * .05) : 0;
      const netBase = totalBaseMinor - discountBaseMinor;
      const snapshotCurrency = { ...invoiceCurrency, rate: snapshotRate };
      const totalMinor = fromBaseMinor(netBase, snapshotCurrency);
      const invoiceId = crypto.randomUUID();
      const invoice = {
        id: invoiceId, number: `DEMO-${date.toISOString().slice(0, 10).replace(/-/g, '')}-${n + 1}`,
        createdAt: date.toISOString(), user: n ? 'sales' : 'admin', userName: n ? 'مدير المبيعات' : 'مدير النظام',
        customerPhone: '', currency: { code: invoiceCurrency.code, symbol: invoiceCurrency.symbol, decimals: invoiceCurrency.decimals, rate: snapshotRate },
        exchangeRate: snapshotRate, subtotalBaseMinor: totalBaseMinor, discountBaseMinor, totalBaseMinor: netBase,
        totalMinor, receivedMinor: totalMinor, changeMinor: 0, paymentMethod: ['cash', 'bank', 'bankak'][dayOffset % 3],
        paymentReference: dayOffset % 3 ? `DEMO${dayOffset}${n}` : '', items: lineItems
      };
      await put('invoices', invoice);
      await put('cashTransactions', { id: crypto.randomUUID(), invoiceId, createdAt: date.toISOString(), currency: invoiceCurrency.code, amountMinor: totalMinor, amountBaseMinor: netBase, method: invoice.paymentMethod, user: invoice.user, type: 'sale', rate: snapshotRate });
      for (const item of lineItems) await put('movements', { id: crypto.randomUUID(), productId: item.productId, productName: item.name, quantity: -item.quantity, type: 'sale', reference: invoice.number, createdAt: date.toISOString(), user: invoice.user });
    }
    if (dayOffset % 6 === 0) {
      const expenseCurrency = settings.currencies[dayOffset % settings.currencies.length];
      const amountMinor = parseMinor(150 + (dayOffset % 5) * 75, expenseCurrency.decimals);
      const expenseBaseMinor = toBaseMinor(amountMinor, expenseCurrency);
      const expense = { id: crypto.randomUUID(), title: ['مواصلات','نظافة','اتصالات'][dayOffset % 3], category: 'تشغيل', amountMinor, currency: expenseCurrency.code, amountBaseMinor: expenseBaseMinor, user: 'admin', date: date.toISOString() };
      await put('expenses', expense);
      await put('cashTransactions', { id: crypto.randomUUID(), expenseId: expense.id, createdAt: date.toISOString(), currency: expenseCurrency.code, amountMinor: -amountMinor, amountBaseMinor: -expenseBaseMinor, method: 'cash', user: 'admin', type: 'expense', rate: expenseCurrency.rate });
    }
  }
  for (const product of demoProductsWithIds) await put('products', product);
  await recordAudit(getState().user, 'تحميل بيانات تجريبية', '30 منتج طاقة شمسية و60 يوماً من المبيعات');
  await refreshProducts();
  await render();
  toast('تم تحميل 30 منتج طاقة شمسية وبيانات مبيعات تجريبية لآخر 60 يوماً.');
}
function handleModalClick(event) {
  const action = event.target.closest('[data-modal-action]');
  if (!action) return;
  if (action.dataset.modalAction === 'close') document.getElementById('modal-root').replaceChildren();
  if (action.dataset.modalAction === 'invoice-print') printInvoice();
  if (action.dataset.modalAction === 'add-variant') document.getElementById('variant-rows')?.insertAdjacentHTML('beforeend', variantEditorRow());
  if (action.dataset.modalAction === 'remove-variant') action.closest('[data-variant-row]')?.remove();
  if (action.dataset.modalAction === 'variant-barcode') {
    const input = action.closest('[data-variant-row]')?.querySelector('[name="variantBarcode"]');
    if (input) input.value = generateBarcode();
  }
  if (action.dataset.modalAction === 'choose-variant') {
    const productId = action.dataset.productId;
    const barcode = action.dataset.barcode;
    document.getElementById('modal-root').replaceChildren();
    try { addToCart(productId, barcode); }
    catch (error) { toast(error.message || 'تعذر إضافة المتغير.', 'error'); }
  }
}
document.addEventListener('keydown', event => {
  if (!getState().user || getState().view !== 'pos') return;
  if (event.key === 'F2') { event.preventDefault(); document.getElementById('pos-search')?.focus(); }
  else if (event.key === 'F4') { event.preventDefault(); document.getElementById('cart-discount')?.focus(); }
  else if (event.key === 'F8') {
    event.preventDefault();
    const enabled = currencies();
    const currentIndex = enabled.findIndex(item => item.code === displayCurrency);
    displayCurrency = enabled[(currentIndex + 1) % enabled.length].code;
    setState({ displayCurrency });
    syncCurrencySelect();
    render();
  } else if (event.key === 'F9') {
    event.preventDefault();
    checkout().catch(error => toast(error.message, 'error'));
  } else if (event.key === 'Escape' && cart.length && !document.querySelector('.modal-backdrop')) {
    if (confirm('هل تريد إلغاء محتويات السلة؟')) { cart = []; cartDiscountBaseMinor = 0; cartDiscountPercent = 0; renderPos(); }
  }
});
initialize().catch(error => {
  console.error('تعذر بدء التطبيق:', error);
  document.getElementById('login-error').textContent = error.message || 'تعذر بدء التطبيق. تحقق من دعم المتصفح للتخزين المحلي.';
  showLogin();
});
