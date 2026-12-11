const { Telegraf, Markup } = require('telegraf');
const config = require('./config');
const db = require('./database');
const nomenclatureModel = require('./models/nomenclature');
const departmentsModel = require('./models/departments');
const transactionsModel = require('./models/transactions');
const helpers = require('./utils/helpers');

// Проверка конфигурации
if (!config.BOT_TOKEN) {
  console.error('❌ Ошибка: BOT_TOKEN не задан! Создайте файл .env на основе .env.example');
  process.exit(1);
}

const bot = new Telegraf(config.BOT_TOKEN);

// Кастомная сессия в памяти
const sessions = new Map();

bot.use((ctx, next) => {
  const userId = ctx.from?.id;
  if (!userId) return next();
  if (!sessions.has(userId)) {
    sessions.set(userId, {});
  }
  ctx.session = sessions.get(userId);
  return next();
});

// ==========================================
// УТИЛИТЫ
// ==========================================

function isOwner(ctx) {
  return ctx.from.id === config.OWNER_ID;
}

function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function resetWizard(ctx) {
  if (!ctx.session) ctx.session = {};
  ctx.session.wizard = null;
  ctx.session.reportWizard = null;
  ctx.session.addItemWizard = null;
  ctx.session.addDeptWizard = null;
}

// ==========================================
// КЛАВИАТУРЫ
// ==========================================

function getMainMenu() {
  return Markup.keyboard([
    ['📦 Передать ТМЦ'],
    ['📊 Мои последние передачи'],
  ]).resize();
}

function getOwnerMenu() {
  return Markup.keyboard([
    ['📦 Передать ТМЦ'],
    ['📊 Мои последние передачи'],
    ['📋 Отчёт за сегодня', '📋 Отчёт за неделю'],
    ['📋 Отчёт за месяц', '📋 Отчёт произвольный'],
    ['🗃 Остатки на складе'],
    ['⚙️ Добавить товар', '⚙️ Добавить подразделение'],
    ['📥 Экспорт в CSV'],
  ]).resize();
}

function getCancelButton() {
  return Markup.keyboard([['❌ Отмена']]).resize();
}

// ==========================================
// INLINE КЛАВИАТУРЫ ДЛЯ WIZARD
// ==========================================

// Список товаров (inline кнопки)
function getItemButtons(items, page = 0) {
  const perPage = 6;
  const start = page * perPage;
  const pageItems = items.slice(start, start + perPage);
  const totalPages = Math.ceil(items.length / perPage);

  const buttons = pageItems.map(item => {
    const label = `${item.name} (${item.quantity} ${item.unit})`;
    return [Markup.button.callback(label, `pick_item_${item.id}`)];
  });

  // Навигация
  const nav = [];
  if (page > 0) nav.push(Markup.button.callback('◀️ Назад', `items_page_${page - 1}`));
  if (page < totalPages - 1) nav.push(Markup.button.callback('Вперёд ▶️', `items_page_${page + 1}`));
  if (nav.length > 0) buttons.push(nav);

  // Поиск
  buttons.push([Markup.button.callback('🔍 Поиск по названию', 'search_item')]);
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);

  return Markup.inlineKeyboard(buttons);
}

// Список подразделений (inline кнопки)
function getDeptButtons(depts, page = 0) {
  const perPage = 6;
  const start = page * perPage;
  const pageDepts = depts.slice(start, start + perPage);
  const totalPages = Math.ceil(depts.length / perPage);

  const buttons = pageDepts.map(dept => {
    return [Markup.button.callback(dept.name, `pick_dept_${dept.id}`)];
  });

  // Навигация
  const nav = [];
  if (page > 0) nav.push(Markup.button.callback('◀️ Назад', `depts_page_${page - 1}`));
  if (page < totalPages - 1) nav.push(Markup.button.callback('Вперёд ▶️', `depts_page_${page + 1}`));
  if (nav.length > 0) buttons.push(nav);

  // Поиск
  buttons.push([Markup.button.callback('🔍 Поиск по названию', 'search_dept')]);
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);

  return Markup.inlineKeyboard(buttons);
}

// Кнопки количества
function getQuantityButtons() {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback('1', 'qty_1'),
      Markup.button.callback('5', 'qty_5'),
      Markup.button.callback('10', 'qty_10'),
    ],
    [
      Markup.button.callback('20', 'qty_20'),
      Markup.button.callback('50', 'qty_50'),
      Markup.button.callback('100', 'qty_100'),
    ],
    [Markup.button.callback('✏️ Ввести своё количество', 'qty_custom')],
    [Markup.button.callback('◀️ Назад к товару', 'back_to_items')],
    [Markup.button.callback('❌ Отмена', 'cancel_wizard')],
  ]);
}

// Подтверждение
function getConfirmButtons() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('✅ Подтвердить передачу', 'confirm_transfer')],
    [Markup.button.callback('◀️ Назад', 'back_to_depts')],
    [Markup.button.callback('❌ Отмена', 'cancel_wizard')],
  ]);
}

// ==========================================
// WIZARD: ФОРМИРОВАНИЕ СООБЩЕНИЙ
// ==========================================

function buildItemSelectionMessage(items, page = 0) {
  const perPage = 6;
  const start = page * perPage;
  const totalPages = Math.ceil(items.length / perPage);
  
  return `📦 <b>Выберите товар</b>\n\n` +
    `Нажмите на нужный товар или воспользуйтесь поиском 🔍\n` +
    `Страница ${page + 1} из ${totalPages || 1} (всего: ${items.length})`;
}

function buildQuantityMessage(item) {
  return `📦 Выбрано: <b>${escapeHtml(item.name)}</b>\n` +
    `📊 Остаток на складе: <b>${item.quantity} ${escapeHtml(item.unit)}</b>\n\n` +
    `Выберите количество для передачи:`;
}

function buildDeptSelectionMessage(item, qty, depts, page = 0) {
  const perPage = 6;
  const start = page * perPage;
  const totalPages = Math.ceil(depts.length / perPage);

  return `📦 <b>${escapeHtml(item.name)}</b> — <b>${qty} ${escapeHtml(item.unit)}</b>\n\n` +
    `🏢 Выберите подразделение-получатель:\n` +
    `Страница ${page + 1} из ${totalPages || 1} (всего: ${depts.length})`;
}

// buildConfirmMessage используется в callback confirm_transfer
function buildConfirmMessage(item, qty, dept, userName, now) {
  return `✅ <b>Подтвердите передачу</b>\n\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `📋 ТМЦ: <b>${escapeHtml(item.name)}</b>\n` +
    `📊 Количество: <b>${qty} ${escapeHtml(item.unit)}</b>\n` +
    `🏢 Подразделение: <b>${escapeHtml(dept.name)}</b>\n` +
    `👤 Выдал: ${escapeHtml(userName)}\n` +
    `🕐 Дата: ${now}\n` +
    `━━━━━━━━━━━━━━━━━━\n\n` +
    `Нажмите ✅ для подтверждения`;
}

// ==========================================
// КОМАНДЫ
// ==========================================

bot.start((ctx) => {
  const isOwnerUser = ctx.from.id === config.OWNER_ID;
  const keyboard = isOwnerUser ? getOwnerMenu() : getMainMenu();
  ctx.reply(
    `👋 Добро пожаловать, ${ctx.from.first_name}!\n\n` +
    `🤖 Бот складского учёта ТМЦ\n\n` +
    `📦 Нажмите «Передать ТМЦ» для оформления передачи\n` +
    (isOwnerUser ? `\n🔑 Вы — владелец склада. Доступны дополнительные команды:\n` +
    `/report — отчёт за период\n` +
    `/additem — добавить товар\n` +
    `/adddept — добавить подразделение\n` +
    `/balance — остатки на складе\n` +
    `/export — экспорт всех операций\n` : ''),
    keyboard
  );
});

bot.help((ctx) => {
  ctx.reply(
    `📖 Справка по боту:\n\n` +
    `📦 <b>Передать ТМЦ</b> — оформить передачу товара подразделению\n` +
    `📊 <b>Мои последние передачи</b> — история ваших передач\n\n` +
    (ctx.from.id === config.OWNER_ID ? 
    `🔑 <b>Команды владельца:</b>\n` +
    `/report — отчёт за произвольный период\n` +
    `/additem — добавить товар в номенклатуру\n` +
    `/adddept — добавить подразделение\n` +
    `/balance — текущие остатки\n` +
    `/export — экспорт в CSV\n` : ''),
    { parse_mode: 'HTML' }
  );
});

// ==========================================
// КНОПКИ МЕНЮ
// ==========================================

bot.hears('📦 Передать ТМЦ', async (ctx) => {
  const items = nomenclatureModel.getAllItems();
  
  if (items.length === 0) {
    ctx.reply('📭 Номенклатура пуста. Добавьте товары через /additem');
    return;
  }

  // Инициализируем wizard
  ctx.session.wizard = {
    step: 'select_item',
    itemPage: 0,
    deptPage: 0,
    searchMode: null,
  };

  await ctx.reply(
    buildItemSelectionMessage(items, 0),
    { parse_mode: 'HTML', ...getItemButtons(items, 0) }
  );
});

bot.hears('❌ Отмена', (ctx) => {
  resetWizard(ctx);
  const isOwnerUser = ctx.from.id === config.OWNER_ID;
  const keyboard = isOwnerUser ? getOwnerMenu() : getMainMenu();
  ctx.reply('❌ Операция отменена.', keyboard);
});

bot.hears('📊 Мои последние передачи', (ctx) => {
  const transactions = db.prepare(
    'SELECT * FROM transactions WHERE issued_by_id = ? ORDER BY created_at DESC LIMIT 10'
  ).all(ctx.from.id);

  if (transactions.length === 0) {
    ctx.reply('📭 У вас пока нет передач.');
    return;
  }

  let message = '📊 <b>Ваши последние передачи:</b>\n\n';
  transactions.forEach((t, i) => {
    message += `${i + 1}. 📦 ${escapeHtml(t.item_name)} — ${t.quantity} шт → ${escapeHtml(t.department_name)}\n`;
    message += `   🕐 ${helpers.formatDateTime(t.created_at)}\n\n`;
  });

  ctx.reply(message, { parse_mode: 'HTML' });
});

bot.hears('📋 Отчёт за сегодня', (ctx) => {
  if (!isOwner(ctx)) return;
  sendReport(ctx, helpers.getStartOfDay(0), helpers.getEndOfDay(0), '📋 Отчёт за сегодня');
});

bot.hears('📋 Отчёт за неделю', (ctx) => {
  if (!isOwner(ctx)) return;
  sendReport(ctx, helpers.getStartOfDay(7), helpers.getEndOfDay(0), '📋 Отчёт за неделю');
});

bot.hears('📋 Отчёт за месяц', (ctx) => {
  if (!isOwner(ctx)) return;
  sendReport(ctx, helpers.getStartOfMonth(0), helpers.getEndOfDay(0), '📋 Отчёт за текущий месяц');
});

bot.hears('📋 Отчёт произвольный', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.reportWizard = { step: 'start_date' };
  ctx.reply('📅 Введите начальную дату (ДД.ММ.ГГГГ):', getCancelButton());
});

bot.hears('🗃 Остатки на складе', (ctx) => {
  if (!isOwner(ctx)) return;
  const items = nomenclatureModel.getAllItems();
  if (items.length === 0) {
    ctx.reply('📭 Номенклатура пуста.');
    return;
  }
  let message = '🗃 <b>Остатки на складе:</b>\n\n';
  items.forEach(item => {
    const status = item.quantity <= 0 ? '🔴' : item.quantity <= 5 ? '🟡' : '🟢';
    message += `${status} ${escapeHtml(item.name)}: ${item.quantity} ${escapeHtml(item.unit)}\n`;
  });
  ctx.reply(message, { parse_mode: 'HTML' });
});

bot.hears('📥 Экспорт в CSV', async (ctx) => {
  if (!isOwner(ctx)) return;
  const start = helpers.getStartOfMonth(1);
  const end = helpers.getEndOfDay(0);
  const transactions = transactionsModel.getAllTransactions(start, end);
  if (transactions.length === 0) {
    ctx.reply('📭 Нет данных для экспорта.');
    return;
  }
  const csv = helpers.toCSV(transactions);
  const buffer = Buffer.from(csv, 'utf-8');
  await ctx.replyWithDocument({
    source: buffer,
    filename: `warehouse_export_${new Date().toISOString().split('T')[0]}.csv`
  }, {
    caption: `📥 Экспорт с ${helpers.formatDate(start)} по ${helpers.formatDate(end)}\nЗаписей: ${transactions.length}`
  });
});

bot.hears('⚙️ Добавить товар', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.addItemWizard = { step: 'name' };
  ctx.reply('➕ Введите название товара:', getCancelButton());
});

bot.hears('⚙️ Добавить подразделение', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.addDeptWizard = { step: 'name' };
  ctx.reply('➕ Введите название подразделения:', getCancelButton());
});

// ==========================================
// SLASH КОМАНДЫ
// ==========================================

bot.command('balance', (ctx) => {
  if (!isOwner(ctx)) return;
  const items = nomenclatureModel.getAllItems();
  if (items.length === 0) { ctx.reply('📭 Номенклатура пуста.'); return; }
  let message = '🗃 <b>Остатки на складе:</b>\n\n';
  items.forEach(item => {
    const status = item.quantity <= 0 ? '🔴' : item.quantity <= 5 ? '🟡' : '🟢';
    message += `${status} ${escapeHtml(item.name)}: ${item.quantity} ${escapeHtml(item.unit)}\n`;
  });
  ctx.reply(message, { parse_mode: 'HTML' });
});

bot.command('report', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.reportWizard = { step: 'start_date' };
  ctx.reply('📅 Введите начальную дату (ДД.ММ.ГГГГ):', getCancelButton());
});

bot.command('additem', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.addItemWizard = { step: 'name' };
  ctx.reply('➕ Введите название товара:', getCancelButton());
});

bot.command('adddept', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.addDeptWizard = { step: 'name' };
  ctx.reply('➕ Введите название подразделения:', getCancelButton());
});

bot.command('export', async (ctx) => {
  if (!isOwner(ctx)) return;
  const start = helpers.getStartOfMonth(1);
  const end = helpers.getEndOfDay(0);
  const transactions = transactionsModel.getAllTransactions(start, end);
  if (transactions.length === 0) { ctx.reply('📭 Нет данных для экспорта.'); return; }
  const csv = helpers.toCSV(transactions);
  const buffer = Buffer.from(csv, 'utf-8');
  await ctx.replyWithDocument({
    source: buffer,
    filename: `warehouse_export_${new Date().toISOString().split('T')[0]}.csv`
  }, {
    caption: `📥 Экспорт с ${helpers.formatDate(start)} по ${helpers.formatDate(end)}\nЗаписей: ${transactions.length}`
  });
});

// ==========================================
// CALLBACK ОБРАБОТЧИКИ — WIZARD ПЕРЕДАЧИ ТМЦ
// ==========================================

// Отмена wizard
bot.action('cancel_wizard', (ctx) => {
  resetWizard(ctx);
  ctx.answerCbQuery();
  const isOwnerUser = ctx.from.id === config.OWNER_ID;
  const keyboard = isOwnerUser ? getOwnerMenu() : getMainMenu();
  try {
    ctx.editMessageText('❌ Операция отменена.');
  } catch (e) {}
  ctx.reply('Выберите действие:', keyboard);
});

// === ВЫБОР ТОВАРА ===

// Выбор товара из списка
bot.action(/pick_item_(\d+)/, (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz || wiz.step !== 'select_item') return ctx.answerCbQuery();

  const itemId = parseInt(ctx.match[1]);
  const item = nomenclatureModel.getItemById(itemId);
  if (!item) { ctx.answerCbQuery('❌ Не найден'); return; }
  if (item.quantity <= 0) { ctx.answerCbQuery('⚠️ Товар закончился!'); return; }

  wiz.selectedItem = item;
  wiz.step = 'select_quantity';
  ctx.answerCbQuery(`✅ ${item.name}`);

  ctx.editMessageText(
    buildQuantityMessage(item),
    { parse_mode: 'HTML', ...getQuantityButtons() }
  );
});

// Пагинация товаров
bot.action(/items_page_(\d+)/, (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();

  const page = parseInt(ctx.match[1]);
  wiz.itemPage = page;
  ctx.answerCbQuery();

  const items = nomenclatureModel.getAllItems();
  ctx.editMessageText(
    buildItemSelectionMessage(items, page),
    { parse_mode: 'HTML', ...getItemButtons(items, page) }
  );
});

// Кнопка "Поиск по названию" (товар)
bot.action('search_item', (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  
  wiz.step = 'typing_item_search';
  wiz.searchMode = 'item';
  ctx.answerCbQuery('Введите название товара');

  ctx.editMessageText(
    '🔍 <b>Поиск товара</b>\n\nВведите название (или часть названия) товара:',
    { parse_mode: 'HTML' }
  );
});

// Назад к выбору товара
bot.action('back_to_items', (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  
  wiz.step = 'select_item';
  ctx.answerCbQuery();

  const items = nomenclatureModel.getAllItems();
  ctx.editMessageText(
    buildItemSelectionMessage(items, 0),
    { parse_mode: 'HTML', ...getItemButtons(items, 0) }
  );
});

// === ВЫБОР КОЛИЧЕСТВА ===

// Быстрое количество
bot.action(/qty_(\d+)/, (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz || wiz.step !== 'select_quantity') return ctx.answerCbQuery();

  const qty = parseInt(ctx.match[1]);
  if (qty > wiz.selectedItem.quantity) {
    ctx.answerCbQuery(`⚠️ Максимум: ${wiz.selectedItem.quantity}`);
    return;
  }

  wiz.quantity = qty;
  wiz.step = 'select_department';
  wiz.deptPage = 0;
  ctx.answerCbQuery(`${qty} ${wiz.selectedItem.unit}`);

  const depts = departmentsModel.getAllDepartments();
  ctx.editMessageText(
    buildDeptSelectionMessage(wiz.selectedItem, qty, depts, 0),
    { parse_mode: 'HTML', ...getDeptButtons(depts, 0) }
  );
});

// Своё количество
bot.action('qty_custom', (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz || wiz.step !== 'select_quantity') return ctx.answerCbQuery();

  wiz.step = 'typing_quantity';
  ctx.answerCbQuery('Введите количество');

  ctx.editMessageText(
    `✏️ <b>Введите количество</b>\n\n` +
    `Товар: ${escapeHtml(wiz.selectedItem.name)}\n` +
    `Максимум: ${wiz.selectedItem.quantity} ${escapeHtml(wiz.selectedItem.unit)}\n\n` +
    `Введите число:`,
    { parse_mode: 'HTML' }
  );
});

// === ВЫБОР ПОДРАЗДЕЛЕНИЯ ===

// Выбор подразделения
bot.action(/pick_dept_(\d+)/, (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz || wiz.step !== 'select_department') return ctx.answerCbQuery();

  const deptId = parseInt(ctx.match[1]);
  const dept = departmentsModel.getDepartmentById(deptId);
  if (!dept) { ctx.answerCbQuery('❌ Не найдено'); return; }

  wiz.selectedDepartment = dept;
  wiz.step = 'confirm';
  ctx.answerCbQuery(`✅ ${dept.name}`);

  const now = helpers.getCurrentDateTime();
  const userName = `${ctx.from.first_name}${ctx.from.last_name ? ' ' + ctx.from.last_name : ''}`;

  ctx.editMessageText(
    `✅ <b>Подтвердите передачу</b>\n\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `📋 ТМЦ: <b>${escapeHtml(wiz.selectedItem.name)}</b>\n` +
    `📊 Количество: <b>${wiz.quantity} ${escapeHtml(wiz.selectedItem.unit)}</b>\n` +
    `🏢 Подразделение: <b>${escapeHtml(dept.name)}</b>\n` +
    `👤 Выдал: ${escapeHtml(userName)}\n` +
    `🕐 Дата: ${now}\n` +
    `━━━━━━━━━━━━━━━━━━\n\n` +
    `Нажмите ✅ для подтверждения`,
    { parse_mode: 'HTML', ...getConfirmButtons() }
  );
});

// Пагинация подразделений
bot.action(/depts_page_(\d+)/, (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();

  const page = parseInt(ctx.match[1]);
  wiz.deptPage = page;
  ctx.answerCbQuery();

  const depts = departmentsModel.getAllDepartments();
  ctx.editMessageText(
    buildDeptSelectionMessage(wiz.selectedItem, wiz.quantity, depts, page),
    { parse_mode: 'HTML', ...getDeptButtons(depts, page) }
  );
});

// Кнопка "Поиск по названию" (подразделение)
bot.action('search_dept', (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();

  wiz.step = 'typing_dept_search';
  wiz.searchMode = 'dept';
  ctx.answerCbQuery('Введите название подразделения');

  ctx.editMessageText(
    '🔍 <b>Поиск подразделения</b>\n\nВведите название (или часть названия):',
    { parse_mode: 'HTML' }
  );
});

// Назад к выбору подразделения
bot.action('back_to_depts', (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();

  wiz.step = 'select_department';
  wiz.deptPage = 0;
  ctx.answerCbQuery();

  const depts = departmentsModel.getAllDepartments();
  ctx.editMessageText(
    buildDeptSelectionMessage(wiz.selectedItem, wiz.quantity, depts, 0),
    { parse_mode: 'HTML', ...getDeptButtons(depts, 0) }
  );
});

// === ПОДТВЕРЖДЕНИЕ ===

bot.action('confirm_transfer', async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz || wiz.step !== 'confirm') return ctx.answerCbQuery();

  const now = helpers.getCurrentDateTime();
  const userName = `${ctx.from.first_name}${ctx.from.last_name ? ' ' + ctx.from.last_name : ''}`;
  const userUsername = ctx.from.username ? `@${ctx.from.username}` : '';

  // Создаём запись
  const transactionId = transactionsModel.createTransaction({
    itemId: wiz.selectedItem.id,
    itemName: wiz.selectedItem.name,
    quantity: wiz.quantity,
    departmentId: wiz.selectedDepartment.id,
    departmentName: wiz.selectedDepartment.name,
    issuedById: ctx.from.id,
    issuedByName: userName,
    issuedByUsername: userUsername,
  });

  // Уменьшаем остаток
  nomenclatureModel.updateItemQuantity(wiz.selectedItem.id, -wiz.quantity);

  // Сообщение в канал мониторинга
  const monitoringMessage = 
    `📦 <b>ПЕРЕДАЧА ТМЦ</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `📋 ТМЦ: <b>${escapeHtml(wiz.selectedItem.name)}</b>\n` +
    `📊 Количество: <b>${wiz.quantity} ${escapeHtml(wiz.selectedItem.unit)}</b>\n` +
    `🏢 Подразделение: <b>${escapeHtml(wiz.selectedDepartment.name)}</b>\n` +
    `👤 Выдал: ${escapeHtml(userName)} ${userUsername}\n` +
    `🕐 Дата: ${now}\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `№ операции: ${transactionId}`;

  if (config.MONITORING_CHAT_ID) {
    try {
      await bot.telegram.sendMessage(config.MONITORING_CHAT_ID, monitoringMessage, { parse_mode: 'HTML' });
    } catch (err) {
      console.error('Ошибка отправки в канал мониторинга:', err.message);
    }
  }

  ctx.answerCbQuery('✅ Передано!');
  
  try {
    ctx.editMessageText(
      `✅ <b>Передача оформлена!</b>\n\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `📋 ТМЦ: ${escapeHtml(wiz.selectedItem.name)}\n` +
      `📊 Кол-во: ${wiz.quantity} ${escapeHtml(wiz.selectedItem.unit)}\n` +
      `🏢 Подразделение: ${escapeHtml(wiz.selectedDepartment.name)}\n` +
      `🕐 ${now}\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `№ операции: ${transactionId}`,
      { parse_mode: 'HTML' }
    );
  } catch (e) {}

  resetWizard(ctx);
  const isOwnerUser = ctx.from.id === config.OWNER_ID;
  const keyboard = isOwnerUser ? getOwnerMenu() : getMainMenu();
  ctx.reply('Что дальше?', keyboard);
});

// ==========================================
// ТЕКСТОВЫЕ ОБРАБОТЧИКИ (ввод текста)
// ==========================================

bot.on('text', async (ctx) => {
  if (!ctx.session) ctx.session = {};
  const text = ctx.message.text;

  // === Поиск товара (ввод текста) ===
  if (ctx.session.wizard?.step === 'typing_item_search') {
    const results = nomenclatureModel.searchNomenclature(text, 8);
    
    if (results.length === 0) {
      ctx.reply(
        `😔 Ничего не найдено по запросу "${escapeHtml(text)}"\n\nПопробуйте другое название:`,
        { parse_mode: 'HTML' }
      );
      return;
    }

    ctx.session.wizard.step = 'select_item';
    ctx.session.wizard.itemPage = 0;

    const buttons = results.map(item => {
      return [Markup.button.callback(
        `${item.name} (${item.quantity} ${item.unit})`,
        `pick_item_${item.id}`
      )];
    });
    buttons.push([Markup.button.callback('📋 Показать все товары', 'show_all_items')]);
    buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);

    ctx.reply(
      `🔍 Найдено: <b>${results.length}</b>\n\nВыберите товар:`,
      { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) }
    );
    return;
  }

  // === Показать все товары ===
  if (ctx.session.wizard?.searchMode === 'item' && ctx.session.wizard?.step === 'select_item') {
    // Если пользователь просто ввёл текст когда показан список — ищем
    const results = nomenclatureModel.searchNomenclature(text, 8);
    
    if (results.length === 0) {
      ctx.reply(`😔 Ничего не найдено. Попробуйте другое название:`);
      return;
    }

    const buttons = results.map(item => {
      return [Markup.button.callback(
        `${item.name} (${item.quantity} ${item.unit})`,
        `pick_item_${item.id}`
      )];
    });
    buttons.push([Markup.button.callback('📋 Показать все товары', 'show_all_items')]);
    buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);

    ctx.reply(
      `🔍 Найдено: <b>${results.length}</b>\n\nВыберите товар:`,
      { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) }
    );
    return;
  }

  // === Ввод количества ===
  if (ctx.session.wizard?.step === 'typing_quantity') {
    const qty = parseFloat(text.replace(',', '.'));
    const wiz = ctx.session.wizard;

    if (isNaN(qty) || qty <= 0) {
      ctx.reply('⚠️ Введите число (больше 0). Например: 5');
      return;
    }

    if (qty > wiz.selectedItem.quantity) {
      ctx.reply(`⚠️ Максимум: ${wiz.selectedItem.quantity} ${wiz.selectedItem.unit}. Введите меньше:`);
      return;
    }

    wiz.quantity = qty;
    wiz.step = 'select_department';
    wiz.deptPage = 0;

    const depts = departmentsModel.getAllDepartments();
    ctx.reply(
      buildDeptSelectionMessage(wiz.selectedItem, qty, depts, 0),
      { parse_mode: 'HTML', ...getDeptButtons(depts, 0) }
    );
    return;
  }

  // === Поиск подразделения ===
  if (ctx.session.wizard?.step === 'typing_dept_search') {
    const results = departmentsModel.searchDepartments(text, 8);
    
    if (results.length === 0) {
      ctx.reply(`😔 Ничего не найдено. Попробуйте другое название:`);
      return;
    }

    ctx.session.wizard.step = 'select_department';
    ctx.session.wizard.deptPage = 0;

    const buttons = results.map(dept => {
      return [Markup.button.callback(dept.name, `pick_dept_${dept.id}`)];
    });
    buttons.push([Markup.button.callback('📋 Показать все подразделения', 'show_all_depts')]);
    buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);

    ctx.reply(
      `🔍 Найдено: <b>${results.length}</b>\n\nВыберите подразделение:`,
      { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) }
    );
    return;
  }

  // === Report Wizard ===
  if (ctx.session.reportWizard) {
    const rw = ctx.session.reportWizard;
    
    if (rw.step === 'start_date') {
      const parsed = parseDate(text);
      if (!parsed) { ctx.reply('⚠️ Формат: ДД.ММ.ГГГГ'); return; }
      rw.startDate = parsed;
      rw.step = 'end_date';
      ctx.reply('📅 Теперь конечную дату (ДД.ММ.ГГГГ):');
      return;
    }
    
    if (rw.step === 'end_date') {
      const parsed = parseDate(text);
      if (!parsed) { ctx.reply('⚠️ Формат: ДД.ММ.ГГГГ'); return; }
      rw.endDate = parsed;
      ctx.session.reportWizard = null;
      sendReport(ctx, rw.startDate, rw.endDate, '📋 Произвольный отчёт');
      return;
    }
  }

  // === Add Item Wizard ===
  if (ctx.session.addItemWizard) {
    const wiz = ctx.session.addItemWizard;
    
    if (wiz.step === 'name') {
      wiz.name = text;
      wiz.step = 'unit';
      ctx.reply('📏 Единица измерения (шт, кг, л, м) или отправьте "шт":');
      return;
    }
    if (wiz.step === 'unit') {
      wiz.unit = text || 'шт';
      wiz.step = 'quantity';
      ctx.reply('📊 Начальное количество (0 если нет):');
      return;
    }
    if (wiz.step === 'quantity') {
      const qty = parseFloat(text.replace(',', '.'));
      if (isNaN(qty) || qty < 0) { ctx.reply('⚠️ Введите число'); return; }
      try {
        nomenclatureModel.addItem(wiz.name, wiz.unit, qty);
        ctx.session.addItemWizard = null;
        ctx.reply(
          `✅ Товар добавлен!\n\n📦 ${wiz.name}\n📏 ${wiz.unit}\n📊 ${qty}`,
          isOwner(ctx) ? getOwnerMenu() : getMainMenu()
        );
      } catch (err) {
        ctx.reply(err.message.includes('UNIQUE') ? '⚠️ Уже существует!' : '❌ Ошибка: ' + err.message);
      }
      return;
    }
  }

  // === Add Department Wizard ===
  if (ctx.session.addDeptWizard) {
    try {
      departmentsModel.addDepartment(text);
      ctx.session.addDeptWizard = null;
      ctx.reply(
        `✅ Подразделение добавлено!\n\n🏢 ${text}`,
        isOwner(ctx) ? getOwnerMenu() : getMainMenu()
      );
    } catch (err) {
      ctx.reply(err.message.includes('UNIQUE') ? '⚠️ Уже существует!' : '❌ Ошибка: ' + err.message);
    }
    return;
  }
});

// Показать все товары (callback)
bot.action('show_all_items', (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  
  wiz.step = 'select_item';
  wiz.itemPage = 0;
  ctx.answerCbQuery();

  const items = nomenclatureModel.getAllItems();
  ctx.editMessageText(
    buildItemSelectionMessage(items, 0),
    { parse_mode: 'HTML', ...getItemButtons(items, 0) }
  );
});

// Показать все подразделения (callback)
bot.action('show_all_depts', (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  
  wiz.step = 'select_department';
  wiz.deptPage = 0;
  ctx.answerCbQuery();

  const depts = departmentsModel.getAllDepartments();
  ctx.editMessageText(
    buildDeptSelectionMessage(wiz.selectedItem, wiz.quantity, depts, 0),
    { parse_mode: 'HTML', ...getDeptButtons(depts, 0) }
  );
});

// ==========================================
// ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
// ==========================================

function parseDate(str) {
  const match = str.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!match) return null;
  const d = new Date(match[3], match[2] - 1, match[1]);
  if (isNaN(d.getTime())) return null;
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

function sendReport(ctx, startDate, endDate, title) {
  const transactions = transactionsModel.getTransactionsByPeriod(startDate, endDate);
  if (transactions.length === 0) {
    ctx.reply(`${title}\n\n📭 Нет операций за указанный период.`);
    return;
  }

  const summary = transactionsModel.getExpenseSummary(startDate, endDate);
  const deptSummary = transactionsModel.getDepartmentSummary(startDate, endDate);
  
  let message = `${title}\n`;
  message += `📅 Период: ${helpers.formatDate(startDate)} — ${helpers.formatDate(endDate)}\n`;
  message += `📊 Всего операций: ${transactions.length}\n\n`;
  message += `📦 <b>Расход по товарам:</b>\n`;
  summary.forEach(s => {
    message += `• ${escapeHtml(s.item_name)}: ${s.total_quantity} шт (${s.operations_count} опер.)\n`;
  });
  message += `\n🏢 <b>По подразделениям:</b>\n`;
  deptSummary.forEach(s => {
    message += `• ${escapeHtml(s.department_name)}: ${s.total_quantity} шт (${s.operations_count} опер.)\n`;
  });

  if (message.length > 4000) {
    ctx.reply(message.substring(0, 4000), { parse_mode: 'HTML' });
    let detail = `📝 <b>Детализация:</b>\n`;
    transactions.forEach(t => {
      detail += `${helpers.formatDateTime(t.created_at)} | ${escapeHtml(t.item_name)} | ${t.quantity} шт → ${escapeHtml(t.department_name)} | ${escapeHtml(t.issued_by_name)}\n`;
    });
    while (detail.length > 0) {
      const chunk = detail.substring(0, 4000);
      detail = detail.substring(4000);
      ctx.reply(chunk, { parse_mode: 'HTML' });
    }
  } else {
    message += `\n📝 <b>Детализация:</b>\n`;
    transactions.forEach(t => {
      message += `${helpers.formatDateTime(t.created_at)} | ${escapeHtml(t.item_name)} | ${t.quantity} шт → ${escapeHtml(t.department_name)} | ${escapeHtml(t.issued_by_name)}\n`;
    });
    ctx.reply(message, { parse_mode: 'HTML' });
  }
}

// ==========================================
// ОБРАБОТКА ОШИБОК И ЗАПУСК
// ==========================================

bot.catch((err, ctx) => {
  console.error('Bot error:', err);
  ctx.reply('⚠️ Произошла ошибка. Попробуйте ещё раз или нажмите ❌ Отмена').catch(() => {});
});

bot.launch().then(() => {
  console.log('✅ Бот запущен!');
  console.log(`👤 Владелец: ${config.OWNER_ID || 'не задан'}`);
  console.log(`📢 Канал мониторинга: ${config.MONITORING_CHAT_ID || 'не задан'}`);
});

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
