import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { DB } from '../db/database.js';
import type { BackupInfo } from '../../shared/types.js';

export async function createBackup(db: DB, backupDir: string): Promise<BackupInfo> {
  await fs.mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `pos-backup-${stamp}.db`;
  const dest = path.join(backupDir, fileName);
  // نسخة احتياطية متسقة عبر VACUUM INTO: تُنشئ قاعدة جديدة مشفرة بنفس المفتاح
  // (دالة backup() الأصلية في SQLCipher لا تدعم النسخ من قاعدة مشفرة إلى ملف غير مشفر)
  db.prepare('VACUUM INTO ?').run(dest);
  const stat = await fs.stat(dest);
  return {
    fileName,
    path: dest,
    sizeBytes: stat.size,
    createdAt: new Date().toISOString(),
  };
}

export async function listBackups(backupDir: string): Promise<BackupInfo[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(backupDir);
  } catch {
    return [];
  }
  const infos: BackupInfo[] = [];
  for (const fileName of entries) {
    if (!fileName.endsWith('.db')) continue;
    try {
      const full = path.join(backupDir, fileName);
      const stat = await fs.stat(full);
      if (!stat.isFile()) continue;
      infos.push({
        fileName,
        path: full,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
      });
    } catch {
      // تجاهل الملفات غير القابلة للقراءة
    }
  }
  infos.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return infos;
}
