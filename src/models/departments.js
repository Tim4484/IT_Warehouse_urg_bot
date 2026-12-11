const db = require('../database');

/**
 * Поиск подразделений по названию
 */
function searchDepartments(query, limit = 8) {
  const stmt = db.prepare(`
    SELECT * FROM departments 
    WHERE name LIKE ? 
    ORDER BY 
      CASE WHEN name LIKE ? || '%' THEN 0 ELSE 1 END,
      name ASC
    LIMIT ?
  `);
  return stmt.all(`%${query}%`, query, limit);
}

/**
 * Получить подразделение по ID
 */
function getDepartmentById(id) {
  return db.prepare('SELECT * FROM departments WHERE id = ?').get(id);
}

/**
 * Получить все подразделения
 */
function getAllDepartments() {
  return db.prepare('SELECT * FROM departments ORDER BY name ASC').all();
}

/**
 * Добавить подразделение
 */
function addDepartment(name, code = '') {
  const stmt = db.prepare(
    'INSERT INTO departments (name, code) VALUES (?, ?)'
  );
  const result = stmt.run(name, code);
  return result.lastInsertRowid;
}

/**
 * Удалить подразделение
 */
function deleteDepartment(id) {
  return db.prepare('DELETE FROM departments WHERE id = ?').run(id);
}

module.exports = {
  searchDepartments,
  getDepartmentById,
  getAllDepartments,
  addDepartment,
  deleteDepartment,
};
