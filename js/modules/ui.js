export function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
export function toast(message, type = 'success') {
  const region = document.getElementById('toast-region');
  const node = document.createElement('div');
  node.className = `toast ${type}`;
  node.textContent = message;
  region.append(node);
  window.setTimeout(() => node.remove(), 3600);
}
export function openModal(title, content, onSubmit) {
  const root = document.getElementById('modal-root');
  root.innerHTML = `<div class="modal-backdrop"><section class="modal glass" role="dialog" aria-modal="true" aria-labelledby="modal-title"><header class="modal-head"><h2 id="modal-title">${escapeHTML(title)}</h2><button class="modal-close" type="button" aria-label="إغلاق">×</button></header><div class="modal-content">${content}</div></section></div>`;
  const backdrop = root.querySelector('.modal-backdrop');
  const close = () => { root.replaceChildren(); document.removeEventListener('keydown', onKey); };
  const onKey = event => { if (event.key === 'Escape') close(); };
  root.querySelector('.modal-close').addEventListener('click', close);
  backdrop.addEventListener('click', event => { if (event.target === backdrop) close(); });
  document.addEventListener('keydown', onKey);
  const form = root.querySelector('form');
  if (form) form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    try { await onSubmit(new FormData(form), close); }
    catch (error) { toast(error.message || 'تعذر إكمال العملية.', 'error'); submit.disabled = false; }
  });
  const focusable = root.querySelector('input,select,button');
  if (focusable) focusable.focus();
}
export function dateInputValue(date = new Date()) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}
export function printPage() { window.print(); }
