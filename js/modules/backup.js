import { dump, restore } from './db.js';
export async function exportBackup() {
  const data = await dump();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `refd-backup-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
export async function importBackup(file) {
  const parsed = JSON.parse(await file.text());
  await restore(parsed);
}
