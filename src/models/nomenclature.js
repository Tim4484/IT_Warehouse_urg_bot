const db = require('../database');

/**
 * Поиск товаров по названию (нечёткий поиск)
 */
function searchNomenclature(query, limit = 8) {
  const stmt = db.prepare(`
    SELECT * FROM nomenclature 
    WHERE name LIKE ? 
    ORDER BY 
      CASE WHEN name LIKE ? || '%' THEN 0 ELSE 1 END,
      name ASC
    LIMIT ?
  `);
  return stmt.all(`%${query}%`, query, limit);
}

/**
 * Получить товар по ID
 */
function getItemById(id) {
  return db.prepare('SELECT * FROM nomenclature WHERE id = ?').get(id);
}

/**
 * Получить все товары
 */
function getAllItems() {
  return db.prepare('SELECT * FROM nomenclature ORDER BY name ASC').all();
}

/**
 * Добавить товар
 */
function addItem(name, unit = 'шт', quantity = 0, category = '') {
  const stmt = db.prepare(
    'INSERT INTO nomenclature (name, unit, quantity, category) VALUES (?, ?, ?, ?)'
  );
  const result = stmt.run(name, unit, quantity, category);
  return result.lastInsertRowid;
}

/**
 * Обновить остаток товара
 */
function updateItemQuantity(id, delta) {
  const stmt = db.prepare(
    'UPDATE nomenclature SET quantity = quantity + ? WHERE id = ?'
  );
  return stmt.run(delta, id);
}

/**
 * Установить остаток товара
 */
function setItemQuantity(id, quantity) {
  const stmt = db.prepare(
    'UPDATE nomenclature SET quantity = ? WHERE id = ?'
  );
  return stmt.run(quantity, id);
}

/**
 * Удалить товар
 */
function deleteItem(id) {
  return db.prepare('DELETE FROM nomenclature WHERE id = ?').run(id);
}

module.exports = {
  searchNomenclature,
  getItemById,
  getAllItems,
  addItem,
  updateItemQuantity,
  setItemQuantity,
  deleteItem,
};
