/**
 * Парсинг даты из PostgreSQL/SQLite формата
 */
function parseSQLiteDate(dateStr) {
  if (!dateStr) return new Date();
  
  // Если уже объект Date (PostgreSQL возвращает Date объекты)
  if (dateStr instanceof Date) {
    return isNaN(dateStr.getTime()) ? new Date() : dateStr;
  }
  
  // Если строка (SQLite формат)
  if (typeof dateStr === 'string') {
    // SQLite хранит даты как "2026-12-11 06:23:45" или "2026-12-11T06:23:45.000Z"
    // Заменяем пробел на T для корректного парсинга
    const normalized = dateStr.replace(' ', 'T');
    const d = new Date(normalized);
    return isNaN(d.getTime()) ? new Date() : d;
  }
  
  // Если что-то другое — пытаемся преобразовать
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? new Date() : d;
}

/**
 * Форматирование даты
 */
function formatDate(dateStr) {
  const d = parseSQLiteDate(dateStr);
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${day}.${month}.${year}`;
}

/**
 * Форматирование даты и времени
 */
function formatDateTime(dateStr) {
  const d = parseSQLiteDate(dateStr);
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return `${day}.${month}.${year} ${hours}:${minutes}`;
}

/**
 * Получить текущую дату и время в формате для отображения
 */
function getCurrentDateTime() {
  const now = new Date();
  const day = String(now.getDate()).padStart(2, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const year = now.getFullYear();
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  return `${day}.${month}.${year} ${hours}:${minutes}`;
}

/**
 * Получить ISO строку текущей даты
 */
function getCurrentDateISO() {
  return new Date().toISOString();
}

/**
 * Получить начало дня (ISO)
 */
function getStartOfDay(daysAgo = 0) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/**
 * Получить конец дня (ISO)
 */
function getEndOfDay(daysAgo = 0) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(23, 59, 59, 999);
  return d.toISOString();
}

/**
 * Получить начало месяца
 */
function getStartOfMonth(monthsAgo = 0) {
  const d = new Date();
  d.setMonth(d.getMonth() - monthsAgo);
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/**
 * Получить конец месяца
 */
function getEndOfMonth(monthsAgo = 0) {
  const d = new Date();
  d.setMonth(d.getMonth() - monthsAgo + 1);
  d.setDate(0);
  d.setHours(23, 59, 59, 999);
  return d.toISOString();
}

/**
 * Экспорт данных в CSV
 */
function toCSV(transactions) {
  const headers = ['Дата', 'Время', 'ТМЦ', 'Кол-во', 'Ед.изм', 'Подразделение', 'Кто выдал', 'Username'];
  const rows = transactions.map(t => {
    const dt = new Date(t.created_at);
    const date = `${String(dt.getDate()).padStart(2,'0')}.${String(dt.getMonth()+1).padStart(2,'0')}.${dt.getFullYear()}`;
    const time = `${String(dt.getHours()).padStart(2,'0')}:${String(dt.getMinutes()).padStart(2,'0')}`;
    return [date, time, `"${t.item_name}"`, t.quantity, 'шт', `"${t.department_name}"`, `"${t.issued_by_name}"`, t.issued_by_username].join(';');
  });
  return [headers.join(';'), ...rows].join('\n');
}

module.exports = {
  formatDate,
  formatDateTime,
  getCurrentDateTime,
  getCurrentDateISO,
  getStartOfDay,
  getEndOfDay,
  getStartOfMonth,
  getEndOfMonth,
  toCSV,
};
