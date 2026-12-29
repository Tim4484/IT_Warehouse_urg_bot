const { pool } = require('../database');

/**
 * Поиск товаров по названию (нечёткий поиск)
 */
async function searchNomenclature(query, limit = 8) {
  const result = await pool.query(`
    SELECT * FROM nomenclature 
    WHERE name ILIKE $1 
    ORDER BY 
      CASE WHEN name ILIKE $2 THEN 0 ELSE 1 END,
      name ASC
    LIMIT $3
  `, [`%${query}%`, `${query}%`, limit]);
  return result.rows;
}

/**
 * Получить товар по ID
 */
async function getItemById(id) {
  const result = await pool.query('SELECT * FROM nomenclature WHERE id = $1', [id]);
  return result.rows[0];
}

/**
 * Получить все товары (популярные первыми)
 */
async function getAllItems() {
  const result = await pool.query('SELECT * FROM nomenclature ORDER BY is_popular DESC, name ASC');
  return result.rows;
}

/**
 * Получить товары для wizard (передача ТМЦ)
 * Порядок: закреплённые → самые расходуемые → остальные
 */
async function getItemsForWizard() {
  const result = await pool.query(`
    SELECT 
      n.*,
      COALESCE(SUM(t.quantity), 0) as total_expense
    FROM nomenclature n
    LEFT JOIN transactions t ON t.item_id = n.id
    GROUP BY n.id
    ORDER BY 
      n.is_popular DESC,
      total_expense DESC,
      n.name ASC
  `);
  return result.rows;
}

/**
 * Получить популярные товары (закреплённые)
 */
async function getPopularItems() {
  const result = await pool.query('SELECT * FROM nomenclature WHERE is_popular = TRUE ORDER BY name ASC');
  return result.rows;
}

/**
 * Добавить товар
 */
async function addItem(name, unit = 'шт', quantity = 0, category = '') {
  const result = await pool.query(
    'INSERT INTO nomenclature (name, unit, quantity, category) VALUES ($1, $2, $3, $4) ON CONFLICT (name) DO NOTHING RETURNING id',
    [name, unit, quantity, category]
  );
  if (result.rows.length === 0) {
    throw new Error('UNIQUE constraint failed: nomenclature.name');
  }
  return result.rows[0].id;
}

/**
 * Обновить остаток товара
 */
async function updateItemQuantity(id, delta) {
  await pool.query('UPDATE nomenclature SET quantity = quantity + $1 WHERE id = $2', [delta, id]);
}

/**
 * Установить остаток товара
 */
async function setItemQuantity(id, quantity) {
  await pool.query('UPDATE nomenclature SET quantity = $1 WHERE id = $2', [quantity, id]);
}

/**
 * Закрепить/открепить товар (популярный)
 */
async function togglePopular(id) {
  const result = await pool.query('SELECT is_popular FROM nomenclature WHERE id = $1', [id]);
  if (result.rows.length === 0) return null;
  const newValue = !result.rows[0].is_popular;
  await pool.query('UPDATE nomenclature SET is_popular = $1 WHERE id = $2', [newValue, id]);
  return newValue;
}

/**
 * Проверить есть ли транзакции с этим товаром
 */
async function hasTransactions(id) {
  const result = await pool.query(
    'SELECT COUNT(*) as count FROM transactions WHERE item_id = $1',
    [id]
  );
  return parseInt(result.rows[0].count) > 0;
}

/**
 * Получить количество транзакций с этим товаром
 */
async function getTransactionCount(id) {
  const result = await pool.query(
    'SELECT COUNT(*) as count FROM transactions WHERE item_id = $1',
    [id]
  );
  return parseInt(result.rows[0].count);
}

/**
 * Удалить товар
 */
async function deleteItem(id) {
  const hasTrans = await hasTransactions(id);
  if (hasTrans) {
    const count = await getTransactionCount(id);
    throw new Error(`Товар используется в ${count} транзакциях. Удаление невозможно.`);
  }
  await pool.query('DELETE FROM nomenclature WHERE id = $1', [id]);
}

module.exports = {
  searchNomenclature,
  getItemById,
  getAllItems,
  getItemsForWizard,
  getPopularItems,
  addItem,
  updateItemQuantity,
  setItemQuantity,
  togglePopular,
  deleteItem,
};
