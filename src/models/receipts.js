const db = require('../database');

/**
 * Создать запись о поступлении
 */
function createReceipt({ itemId, itemName, quantity, receivedById, receivedByName, receivedByUsername, note = '' }) {
  const stmt = db.prepare(`
    INSERT INTO receipts (item_id, item_name, quantity, received_by_id, received_by_name, received_by_username, note)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const result = stmt.run(itemId, itemName, quantity, receivedById, receivedByName, receivedByUsername, note);
  return result.lastInsertRowid;
}

/**
 * Получить поступления за период
 */
function getReceiptsByPeriod(startDate, endDate) {
  const stmt = db.prepare(`
    SELECT * FROM receipts 
    WHERE created_at >= ? AND created_at <= ?
    ORDER BY created_at DESC
  `);
  return stmt.all(startDate, endDate);
}

/**
 * Получить все поступления (для экспорта)
 */
function getAllReceipts(startDate, endDate) {
  const stmt = db.prepare(`
    SELECT * FROM receipts 
    WHERE created_at >= ? AND created_at <= ?
    ORDER BY created_at ASC
  `);
  return stmt.all(startDate, endDate);
}

module.exports = {
  createReceipt,
  getReceiptsByPeriod,
  getAllReceipts,
};
