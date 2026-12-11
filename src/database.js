const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, '..', 'data', 'warehouse.db'));

// Включаем WAL режим для лучшей производительности
db.pragma('journal_mode = WAL');

// Инициализация таблиц
db.exec(`
  CREATE TABLE IF NOT EXISTS nomenclature (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    unit TEXT DEFAULT 'шт',
    quantity REAL DEFAULT 0,
    category TEXT DEFAULT '',
    is_popular INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL,
    item_name TEXT NOT NULL,
    quantity REAL NOT NULL,
    received_by_id INTEGER NOT NULL,
    received_by_name TEXT NOT NULL,
    received_by_username TEXT DEFAULT '',
    note TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (item_id) REFERENCES nomenclature(id)
  );

  CREATE TABLE IF NOT EXISTS departments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    code TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL,
    item_name TEXT NOT NULL,
    quantity REAL NOT NULL,
    department_id INTEGER NOT NULL,
    department_name TEXT NOT NULL,
    issued_by_id INTEGER NOT NULL,
    issued_by_name TEXT NOT NULL,
    issued_by_username TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (item_id) REFERENCES nomenclature(id),
    FOREIGN KEY (department_id) REFERENCES departments(id)
  );

  CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(created_at);
  CREATE INDEX IF NOT EXISTS idx_transactions_item ON transactions(item_id);
  CREATE INDEX IF NOT EXISTS idx_transactions_department ON transactions(department_id);
  CREATE INDEX IF NOT EXISTS idx_nomenclature_name ON nomenclature(name);
  CREATE INDEX IF NOT EXISTS idx_departments_name ON departments(name);
`);

// Миграция: добавляем поле is_popular если его нет (для существующих БД)
try {
  db.exec(`ALTER TABLE nomenclature ADD COLUMN is_popular INTEGER DEFAULT 0`);
} catch (e) {
  // Поле уже существует — игнорируем
}

try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL,
      item_name TEXT NOT NULL,
      quantity REAL NOT NULL,
      received_by_id INTEGER NOT NULL,
      received_by_name TEXT NOT NULL,
      received_by_username TEXT DEFAULT '',
      note TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (item_id) REFERENCES nomenclature(id)
    )
  `);
} catch (e) {}

module.exports = db;
