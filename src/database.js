const { Pool } = require('pg');
const config = require('./config');

// Проверка конфигурации
if (!config.DATABASE_URL) {
  console.error('❌ Ошибка: DATABASE_URL не задан!');
  console.error('Добавьте переменную DATABASE_URL в Railway');
  process.exit(1);
}

// Создаём пул подключений к PostgreSQL
const pool = new Pool({
  connectionString: config.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false // Railway требует SSL
  }
});

// Инициализация таблиц
async function initDatabase() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS nomenclature (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL UNIQUE,
        unit VARCHAR(50) DEFAULT 'шт',
        quantity NUMERIC DEFAULT 0,
        category VARCHAR(255) DEFAULT '',
        is_popular BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS departments (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL UNIQUE,
        code VARCHAR(50) DEFAULT '',
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS transactions (
        id SERIAL PRIMARY KEY,
        item_id INTEGER NOT NULL REFERENCES nomenclature(id),
        item_name VARCHAR(255) NOT NULL,
        quantity NUMERIC NOT NULL,
        department_id INTEGER NOT NULL REFERENCES departments(id),
        department_name VARCHAR(255) NOT NULL,
        issued_by_id BIGINT NOT NULL,
        issued_by_name VARCHAR(255) NOT NULL,
        issued_by_username VARCHAR(255) DEFAULT '',
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS receipts (
        id SERIAL PRIMARY KEY,
        item_id INTEGER NOT NULL REFERENCES nomenclature(id),
        item_name VARCHAR(255) NOT NULL,
        quantity NUMERIC NOT NULL,
        received_by_id BIGINT NOT NULL,
        received_by_name VARCHAR(255) NOT NULL,
        received_by_username VARCHAR(255) DEFAULT '',
        note TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(created_at);
      CREATE INDEX IF NOT EXISTS idx_transactions_item ON transactions(item_id);
      CREATE INDEX IF NOT EXISTS idx_transactions_department ON transactions(department_id);
      CREATE INDEX IF NOT EXISTS idx_nomenclature_name ON nomenclature(name);
      CREATE INDEX IF NOT EXISTS idx_departments_name ON departments(name);
    `);
    
    console.log('✅ База данных PostgreSQL инициализирована');
  } finally {
    client.release();
  }
}

// Экспортируем пул и функцию инициализации
module.exports = {
  pool,
  initDatabase,
  
  // Вспомогательная функция для выполнения запросов
  query: async (text, params) => {
    const client = await pool.connect();
    try {
      const result = await client.query(text, params);
      return result;
    } finally {
      client.release();
    }
  }
};
