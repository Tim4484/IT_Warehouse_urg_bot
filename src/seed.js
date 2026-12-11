/**
 * Скрипт для начального заполнения базы данных PostgreSQL
 * Запуск: node src/seed.js
 */
require('dotenv').config();
const { pool, initDatabase } = require('./database');

async function seed() {
  console.log('🌱 Инициализация базы данных...');
  await initDatabase();

  console.log('🌱 Заполнение базы данных...');

  // Подразделения
  const departments = [
    'Буровая бригада №1', 'Буровая бригада №2', 'Буровая бригада №3',
    'Буровая бригада №4', 'Буровая бригада №5', 'Буровая бригада №6',
    'Буровая бригада №7', 'Буровая бригада №8', 'Буровая бригада №9',
    'Буровая бригада №10', 'Буровая бригада №11', 'Буровая бригада №12',
    'Буровая бригада №14', 'Буровая бригада №15', 'Буровая бригада №16',
    'Буровая бригада №18', 'Буровая бригада №19', 'Буровая бригада №20',
    'Буровая бригада №21', 'Буровая бригада №22', 'Буровая бригада №23',
    'Буровая бригада №24',
    'Цех №1', 'Цех №2', 'Цех №3',
    'Отдел снабжения', 'Бухгалтерия', 'Транспортный цех',
    'Ремонтная служба', 'Администрация', 'Электроцех',
  ];

  for (const dept of departments) {
    try {
      await pool.query('INSERT INTO departments (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [dept]);
      console.log(`  ✅ Подразделение: ${dept}`);
    } catch (e) {}
  }

  // Товары
  const items = [
    { name: 'Тонер картридж TK-1200', qty: 150 },
    { name: 'Тонер картридж TK-1170', qty: 100 },
    { name: 'Тонер картридж TK-3200', qty: 5 },
    { name: 'Болт М10х50', qty: 500 },
    { name: 'Болт М12х60', qty: 300 },
    { name: 'Гайка М10', qty: 800 },
    { name: 'Гайка М12', qty: 600 },
    { name: 'Шайба 10', qty: 1000 },
    { name: 'Шайба 12', qty: 900 },
    { name: 'Масло моторное 5W-40', qty: 200 },
    { name: 'Масло гидравлическое HLP-46', qty: 150 },
    { name: 'Фильтр масляный', qty: 30 },
    { name: 'Фильтр воздушный', qty: 25 },
    { name: 'Ремень приводной А-1200', qty: 15 },
    { name: 'Ремень приводной Б-2000', qty: 10 },
    { name: 'Подшипник 6205', qty: 40 },
    { name: 'Подшипник 6208', qty: 35 },
    { name: 'Подшипник 6310', qty: 20 },
    { name: 'Кабель ВВГ 3х2.5', qty: 500 },
    { name: 'Кабель ВВГ 3х4', qty: 300 },
    { name: 'Автомат 16А', qty: 50 },
    { name: 'Автомат 25А', qty: 40 },
    { name: 'Лампа LED 12Вт', qty: 100 },
    { name: 'Перчатки х/б', qty: 200 },
    { name: 'Перчатки нитриловые', qty: 300 },
    { name: 'Респиратор FFP2', qty: 150 },
    { name: 'Очки защитные', qty: 50 },
    { name: 'Каска защитная', qty: 30 },
    { name: 'Бумага А4 80г', qty: 100 },
    { name: 'Картридж HP 85A', qty: 10 },
    { name: 'Смазка WD-40 400мл', qty: 60 },
    { name: 'Лента изоляционная', qty: 80 },
    { name: 'Электроды УОНИ 3мм', qty: 50 },
    { name: 'Электроды МР-3 4мм', qty: 40 },
    { name: 'Круг отрезной 125мм', qty: 100 },
    { name: 'Круг отрезной 230мм', qty: 60 },
    { name: 'Круг зачистной 125мм', qty: 80 },
  ];

  for (const item of items) {
    try {
      await pool.query('INSERT INTO nomenclature (name, unit, quantity) VALUES ($1, $2, $3) ON CONFLICT (name) DO NOTHING', [item.name, 'шт', item.qty]);
      console.log(`  ✅ Товар: ${item.name} (${item.qty} шт)`);
    } catch (e) {}
  }

  console.log('\n✅ База данных заполнена!');
  console.log(`   Подразделений: ${departments.length}`);
  console.log(`   Товаров: ${items.length}`);

  await pool.end();
}

seed().catch(err => {
  console.error('❌ Ошибка:', err.message);
  process.exit(1);
});
