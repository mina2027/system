import Database from 'better-sqlite3-multiple-ciphers';
import { runMigrations } from './migrations.js';

export type DB = Database.Database;

export interface OpenDatabaseOptions {
  /** مفتاح التشفير (يُشتق ويُحفظ عبر safeStorage في العملية الرئيسية) */
  key?: string;
  readonly?: boolean;
  fileMustExist?: boolean;
}

/**
 * يفتح قاعدة بيانات SQLite المحلية المشفرة (SQLCipher عبر better-sqlite3-multiple-ciphers)
 * ويشغّل الترحيلات. عند فتح قاعدة جديدة بمفتاح، يتم تفعيل التشفير قبل أي كتابة.
 */
export function openDatabase(file: string, options: OpenDatabaseOptions = {}): DB {
  const db = new Database(file, {
    readonly: options.readonly ?? false,
    fileMustExist: options.fileMustExist ?? false,
  });
  if (options.key) {
    const escaped = options.key.replace(/'/g, "''");
    db.pragma(`key='${escaped}'`);
  }
  if (!options.readonly) {
    db.pragma('journal_mode = WAL');
  }
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  if (!options.readonly) {
    runMigrations(db);
  }
  return db;
}

/** يتحقق أن المفتاح يفتح قاعدة مشفرة (يرمي استثناءً عند الخطأ) */
export function verifyKey(db: DB): void {
  db.prepare('SELECT count(*) AS c FROM sqlite_master').get();
}
