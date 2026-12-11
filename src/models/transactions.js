const db = require('../database');

/**
 * Создать транзакцию (передачу ТМЦ)
 */
function createTransaction({ itemId, itemName, quantity, departmentId, departmentName, issuedById, issuedByName, issuedByUsername }) {
  const stmt = db.prepare(`
    INSERT INTO transactions (item_id, item_name, quantity, department_id, department_name, issued_by_id, issued_by_name, issued_by_username)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const result = stmt.run(itemId, itemName, quantity, departmentId, departmentName, issuedById, issuedByName, issuedByUsername);
  return result.lastInsertRowid;
}

/**
 * Получить транзакции за период
 */
function getTransactionsByPeriod(startDate, endDate) {
  const stmt = db.prepare(`
    SELECT * FROM transactions 
    WHERE created_at >= ? AND created_at <= ?
    ORDER BY created_at DESC
  `);
  return stmt.all(startDate, endDate);
}

/**
 * Получить транзакции по товару
 */
function getTransactionsByItem(itemId, limit = 50) {
  const stmt = db.prepare(`
    SELECT * FROM transactions 
    WHERE item_id = ?
    ORDER BY created_at DESC
    LIMIT ?
  `);
  return stmt.all(itemId, limit);
}

/**
 * Получить транзакции по подразделению
 */
function getTransactionsByDepartment(departmentId, limit = 50) {
  const stmt = db.prepare(`
    SELECT * FROM transactions 
    WHERE department_id = ?
    ORDER BY created_at DESC
    LIMIT ?
  `);
  return stmt.all(departmentId, limit);
}

/**
 * Получить сводку по расходу за период (по товарам)
 */
function getExpenseSummary(startDate, endDate) {
  const stmt = db.prepare(`
    SELECT 
      item_id,
      item_name,
      SUM(quantity) as total_quantity,
      COUNT(*) as operations_count
    FROM transactions 
    WHERE created_at >= ? AND created_at <= ?
    GROUP BY item_id, item_name
    ORDER BY total_quantity DESC
  `);
  return stmt.all(startDate, endDate);
}

/**
 * Получить сводку по подразделениям за период
 */
function getDepartmentSummary(startDate, endDate) {
  const stmt = db.prepare(`
    SELECT 
      department_id,
      department_name,
      SUM(quantity) as total_quantity,
      COUNT(*) as operations_count
    FROM transactions 
    WHERE created_at >= ? AND created_at <= ?
    GROUP BY department_id, department_name
    ORDER BY total_quantity DESC
  `);
  return stmt.all(startDate, endDate);
}

/**
 * Получить последние транзакции
 */
function getRecentTransactions(limit = 10) {
  const stmt = db.prepare(`
    SELECT * FROM transactions 
    ORDER BY created_at DESC 
    LIMIT ?
  `);
  return stmt.all(limit);
}

/**
 * Получить все транзакции (для экспорта)
 */
function getAllTransactions(startDate, endDate) {
  const stmt = db.prepare(`
    SELECT * FROM transactions 
    WHERE created_at >= ? AND created_at <= ?
    ORDER BY created_at ASC
  `);
  return stmt.all(startDate, endDate);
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
