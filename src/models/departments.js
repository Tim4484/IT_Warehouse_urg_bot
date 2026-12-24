const { pool } = require('../database');

/**
 * Поиск подразделений по названию
 */
async function searchDepartments(query, limit = 8) {
  const result = await pool.query(`
    SELECT * FROM departments 
    WHERE name ILIKE $1 
    ORDER BY 
      CASE WHEN name ILIKE $2 THEN 0 ELSE 1 END,
      name ASC
    LIMIT $3
  `, [`%${query}%`, `${query}%`, limit]);
  return result.rows;
}

/**
 * Получить подразделение по ID
 */
async function getDepartmentById(id) {
  const result = await pool.query('SELECT * FROM departments WHERE id = $1', [id]);
  return result.rows[0];
}

/**
 * Получить все подразделения
 */
async function getAllDepartments() {
  const result = await pool.query('SELECT * FROM departments ORDER BY name ASC');
  return result.rows;
}

/**
 * Добавить подразделение
 */
async function addDepartment(name, code = '') {
  const result = await pool.query(
    'INSERT INTO departments (name, code) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING RETURNING id',
    [name, code]
  );
  if (result.rows.length === 0) {
    throw new Error('UNIQUE constraint failed: departments.name');
  }
  return result.rows[0].id;
}

/**
 * Проверить есть ли транзакции с этим подразделением
 */
async function hasTransactions(id) {
  const result = await pool.query(
    'SELECT COUNT(*) as count FROM transactions WHERE department_id = $1',
    [id]
  );
  return parseInt(result.rows[0].count) > 0;
}

/**
 * Получить количество транзакций с этим подразделением
 */
async function getTransactionCount(id) {
  const result = await pool.query(
    'SELECT COUNT(*) as count FROM transactions WHERE department_id = $1',
    [id]
  );
  return parseInt(result.rows[0].count);
}

/**
 * Удалить подразделение
 */
async function deleteDepartment(id) {
  const hasTrans = await hasTransactions(id);
  if (hasTrans) {
    const count = await getTransactionCount(id);
    throw new Error(`Подразделение используется в ${count} транзакциях. Удаление невозможно.`);
  }
  await pool.query('DELETE FROM departments WHERE id = $1', [id]);
}

module.exports = {
  searchDepartments,
  getDepartmentById,
  getAllDepartments,
  addDepartment,
  deleteDepartment,
};
