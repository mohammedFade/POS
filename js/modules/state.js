const listeners = new Map();
const state = { user: null, displayCurrency: 'AED', theme: 'dark', view: 'dashboard' };
export function getState() { return { ...state }; }
export function setState(patch) {
  Object.assign(state, patch);
  for (const callback of listeners.get('change') || []) callback(getState(), patch);
}
export function on(event, callback) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(callback);
  return () => listeners.get(event).delete(callback);
}
export function emit(event, detail) {
  for (const callback of listeners.get(event) || []) callback(detail);
}
