const { pool } = require('../database');

/**
 * Создать транзакцию (передачу ТМЦ)
 */
async function createTransaction({ itemId, itemName, quantity, departmentId, departmentName, issuedById, issuedByName, issuedByUsername }) {
  const result = await pool.query(`
    INSERT INTO transactions (item_id, item_name, quantity, department_id, department_name, issued_by_id, issued_by_name, issued_by_username)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING id
  `, [itemId, itemName, quantity, departmentId, departmentName, issuedById, issuedByName, issuedByUsername]);
  return result.rows[0].id;
}

/**
 * Получить транзакции за период
 */
async function getTransactionsByPeriod(startDate, endDate) {
  const result = await pool.query(`
    SELECT * FROM transactions 
    WHERE created_at >= $1 AND created_at <= $2
    ORDER BY created_at DESC
  `, [startDate, endDate]);
  return result.rows;
}

/**
 * Получить транзакции по товару
 */
async function getTransactionsByItem(itemId, limit = 50) {
  const result = await pool.query(`
    SELECT * FROM transactions 
    WHERE item_id = $1
    ORDER BY created_at DESC
    LIMIT $2
  `, [itemId, limit]);
  return result.rows;
}

/**
 * Получить транзакции по подразделению
 */
async function getTransactionsByDepartment(departmentId, limit = 50) {
  const result = await pool.query(`
    SELECT * FROM transactions 
    WHERE department_id = $1
    ORDER BY created_at DESC
    LIMIT $2
  `, [departmentId, limit]);
  return result.rows;
}

/**
 * Получить сводку по расходу за период (по товарам)
 */
async function getExpenseSummary(startDate, endDate) {
  const result = await pool.query(`
    SELECT 
      item_id,
      item_name,
      SUM(quantity) as total_quantity,
      COUNT(*) as operations_count
    FROM transactions 
    WHERE created_at >= $1 AND created_at <= $2
    GROUP BY item_id, item_name
    ORDER BY total_quantity DESC
  `, [startDate, endDate]);
  return result.rows;
}

/**
 * Получить сводку по подразделениям за период
 */
async function getDepartmentSummary(startDate, endDate) {
  const result = await pool.query(`
    SELECT 
      department_id,
      department_name,
      SUM(quantity) as total_quantity,
      COUNT(*) as operations_count
    FROM transactions 
    WHERE created_at >= $1 AND created_at <= $2
    GROUP BY department_id, department_name
    ORDER BY total_quantity DESC
  `, [startDate, endDate]);
  return result.rows;
}

/**
 * Получить последние транзакции
 */
async function getRecentTransactions(limit = 10) {
  const result = await pool.query(`
    SELECT * FROM transactions 
    ORDER BY created_at DESC 
    LIMIT $1
  `, [limit]);
  return result.rows;
}

/**
 * Получить все транзакции (для экспорта)
 */
async function getAllTransactions(startDate, endDate) {
  const result = await pool.query(`
    SELECT * FROM transactions 
    WHERE created_at >= $1 AND created_at <= $2
    ORDER BY created_at ASC
  `, [startDate, endDate]);
  return result.rows;
}

module.exports = {
  createTransaction,
  getTransactionsByPeriod,
  getTransactionsByItem,
  getTransactionsByDepartment,
  getExpenseSummary,
  getDepartmentSummary,
  getRecentTransactions,
  getAllTransactions,
};
