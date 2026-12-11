/**
 * Скрипт для начального заполнения базы данных
 * Запуск: node src/seed.js
 */
require('dotenv').config();
const db = require('./database');

console.log('🌱 Заполнение базы данных...');

// Добавляем подразделения
const departments = [
  'Цех №1',
  'Цех №2',
  'Цех №3',
  'Отдел снабжения',
  'Бухгалтерия',
  'Отдел кадров',
  'Транспортный цех',
  'Ремонтная служба',
  'Склад ГСМ',
  'Администрация',
  'Отдел качества',
  'Лаборатория',
  'Электроцех',
  'Котельная',
  'Столовая',
];

const insertDept = db.prepare('INSERT OR IGNORE INTO departments (name) VALUES (?)');
departments.forEach(dept => {
  insertDept.run(dept);
  console.log(`  ✅ Подразделение: ${dept}`);
});

// Добавляем номенклатуру (примеры товаров)
const items = [
  { name: 'Болт М10х50', unit: 'шт', qty: 500, category: 'Крепёж' },
  { name: 'Болт М12х60', unit: 'шт', qty: 300, category: 'Крепёж' },
  { name: 'Гайка М10', unit: 'шт', qty: 800, category: 'Крепёж' },
  { name: 'Гайка М12', unit: 'шт', qty: 600, category: 'Крепёж' },
  { name: 'Шайба 10', unit: 'шт', qty: 1000, category: 'Крепёж' },
  { name: 'Шайба 12', unit: 'шт', qty: 900, category: 'Крепёж' },
  { name: 'Масло моторное 5W-40', unit: 'л', qty: 200, category: 'ГСМ' },
  { name: 'Масло гидравлическое HLP-46', unit: 'л', qty: 150, category: 'ГСМ' },
  { name: 'Солидол литол-24', unit: 'кг', qty: 50, category: 'Смазки' },
  { name: 'Фильтр масляный', unit: 'шт', qty: 30, category: 'Запчасти' },
  { name: 'Фильтр воздушный', unit: 'шт', qty: 25, category: 'Запчасти' },
  { name: 'Ремень приводной А-1200', unit: 'шт', qty: 15, category: 'Запчасти' },
  { name: 'Ремень приводной Б-2000', unit: 'шт', qty: 10, category: 'Запчасти' },
  { name: 'Подшипник 6205', unit: 'шт', qty: 40, category: 'Запчасти' },
  { name: 'Подшипник 6208', unit: 'шт', qty: 35, category: 'Запчасти' },
  { name: 'Подшипник 6310', unit: 'шт', qty: 20, category: 'Запчасти' },
  { name: 'Кабель ВВГ 3х2.5', unit: 'м', qty: 500, category: 'Электрика' },
  { name: 'Кабель ВВГ 3х4', unit: 'м', qty: 300, category: 'Электрика' },
  { name: 'Автомат 16А', unit: 'шт', qty: 50, category: 'Электрика' },
  { name: 'Автомат 25А', unit: 'шт', qty: 40, category: 'Электрика' },
  { name: 'Лампа LED 12Вт', unit: 'шт', qty: 100, category: 'Электрика' },
  { name: 'Перчатки х/б', unit: 'пара', qty: 200, category: 'СИЗ' },
  { name: 'Перчатки нитриловые', unit: 'пара', qty: 300, category: 'СИЗ' },
  { name: 'Респиратор FFP2', unit: 'шт', qty: 150, category: 'СИЗ' },
  { name: 'Очки защитные', unit: 'шт', qty: 50, category: 'СИЗ' },
  { name: 'Каска защитная', unit: 'шт', qty: 30, category: 'СИЗ' },
  { name: 'Бумага А4 80г', unit: 'пачка', qty: 100, category: 'Канцелярия' },
  { name: 'Картридж HP 85A', unit: 'шт', qty: 10, category: 'Канцелярия' },
  { name: 'Смазка WD-40 400мл', unit: 'шт', qty: 60, category: 'Расходники' },
  { name: 'Лента изоляционная', unit: 'шт', qty: 80, category: 'Расходники' },
  { name: 'Стяжка кабельная 200мм', unit: 'уп', qty: 40, category: 'Расходники' },
  { name: 'Электроды УОНИ 3мм', unit: 'кг', qty: 50, category: 'Сварка' },
  { name: 'Электроды МР-3 4мм', unit: 'кг', qty: 40, category: 'Сварка' },
  { name: 'Проволока сварочная 1.2мм', unit: 'кг', qty: 30, category: 'Сварка' },
  { name: 'Круг отрезной 125мм', unit: 'шт', qty: 100, category: 'Абразив' },
  { name: 'Круг отрезной 230мм', unit: 'шт', qty: 60, category: 'Абразив' },
  { name: 'Круг зачистной 125мм', unit: 'шт', qty: 80, category: 'Абразив' },
];

const insertItem = db.prepare('INSERT OR IGNORE INTO nomenclature (name, unit, quantity, category) VALUES (?, ?, ?, ?)');
items.forEach(item => {
  insertItem.run(item.name, item.unit, item.qty, item.category);
  console.log(`  ✅ Товар: ${item.name} (${item.qty} ${item.unit})`);
});

console.log('\n✅ База данных заполнена!');
console.log(`   Подразделений: ${departments.length}`);
console.log(`   Товаров: ${items.length}`);
