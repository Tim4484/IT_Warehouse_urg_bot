require('dotenv').config();

module.exports = {
  BOT_TOKEN: process.env.BOT_TOKEN,
  MONITORING_CHAT_ID: process.env.MONITORING_CHAT_ID,
  OWNER_ID: process.env.OWNER_ID ? parseInt(process.env.OWNER_ID) : null,
  
  // Администраторы (дополнительные ID через запятую)
  // Пример: ADMIN_IDS=111222333,444555666
  ADMIN_IDS: process.env.ADMIN_IDS 
    ? process.env.ADMIN_IDS.split(',').map(id => parseInt(id.trim())).filter(id => !isNaN(id))
    : [],
  
  // PostgreSQL (Railway)
  DATABASE_URL: process.env.DATABASE_URL,
  
  // Настройки поиска
  SEARCH_RESULTS_LIMIT: 8, // Максимум результатов при поиске
  
  // Настройки отчётов
  REPORT_PAGE_SIZE: 20, // Записей на страницу в отчёте
};
