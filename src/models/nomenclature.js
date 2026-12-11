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
 * Получить все товары (популярные первыми, потом по алфавиту)
 */
function getAllItems() {
  return db.prepare('SELECT * FROM nomenclature ORDER BY is_popular DESC, name ASC').all();
}

/**
 * Получить товары для wizard (передача ТМЦ)
 * Порядок: закреплённые → самые расходуемые → остальные
 */
function getItemsForWizard() {
  // Получаем все товары с суммарным расходом
  const items = db.prepare(`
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
  `).all();
  
  return items;
}

/**
 * Получить популярные товары (закреплённые)
 */
function getPopularItems() {
  return db.prepare('SELECT * FROM nomenclature WHERE is_popular = 1 ORDER BY name ASC').all();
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
 * Закрепить/открепить товар (популярный)
 */
function togglePopular(id) {
  const item = db.prepare('SELECT is_popular FROM nomenclature WHERE id = ?').get(id);
  if (!item) return null;
  const newValue = item.is_popular ? 0 : 1;
  db.prepare('UPDATE nomenclature SET is_popular = ? WHERE id = ?').run(newValue, id);
  return newValue;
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
  getItemsForWizard,
  getPopularItems,
  addItem,
  updateItemQuantity,
  setItemQuantity,
  togglePopular,
  deleteItem,
};
