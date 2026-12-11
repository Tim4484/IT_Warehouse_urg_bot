const { pool } = require('../database');

/**
 * Создать запись о поступлении
 */
async function createReceipt({ itemId, itemName, quantity, receivedById, receivedByName, receivedByUsername, note = '' }) {
  const result = await pool.query(`
    INSERT INTO receipts (item_id, item_name, quantity, received_by_id, received_by_name, received_by_username, note)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING id
  `, [itemId, itemName, quantity, receivedById, receivedByName, receivedByUsername, note]);
  return result.rows[0].id;
}

/**
 * Получить поступления за период
 */
async function getReceiptsByPeriod(startDate, endDate) {
  const result = await pool.query(`
    SELECT * FROM receipts 
    WHERE created_at >= $1 AND created_at <= $2
    ORDER BY created_at DESC
  `, [startDate, endDate]);
  return result.rows;
}

/**
 * Получить все поступления (для экспорта)
 */
async function getAllReceipts(startDate, endDate) {
  const result = await pool.query(`
    SELECT * FROM receipts 
    WHERE created_at >= $1 AND created_at <= $2
    ORDER BY created_at ASC
  `, [startDate, endDate]);
  return result.rows;
}

module.exports = {
  createReceipt,
  getReceiptsByPeriod,
  getAllReceipts,
};
