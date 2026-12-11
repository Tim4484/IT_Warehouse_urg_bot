const { Telegraf, Markup } = require('telegraf');
const config = require('./config');
const db = require('./database');
const nomenclatureModel = require('./models/nomenclature');
const departmentsModel = require('./models/departments');
const transactionsModel = require('./models/transactions');
const receiptsModel = require('./models/receipts');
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
  ctx.session.receiptWizard = null;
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
    ['📦 Передать ТМЦ', '📥 Поступление на склад'],
    ['📊 Мои последние передачи'],
    ['📋 Отчёт за сегодня', '📋 Отчёт за неделю'],
    ['📋 Отчёт за месяц', '📋 Отчёт произвольный'],
    ['🗃 Остатки на складе'],
    ['⚙️ Добавить товар', '⚙️ Добавить подразделение'],
    ['📌 Закрепить товар', '📌 Снять закрепление'],
    ['📥 Экспорт в CSV'],
  ]).resize();
}

function getCancelButton() {
  return Markup.keyboard([['❌ Отмена']]).resize();
}

// ==========================================
// INLINE КЛАВИАТУРЫ ДЛЯ WIZARD
// ==========================================

// Список товаров (максимум 4 на странице, популярные первыми)
function getItemButtons(items, page = 0) {
  const perPage = 4; // Максимум 4 позиции
  const start = page * perPage;
  const pageItems = items.slice(start, start + perPage);
  const totalPages = Math.ceil(items.length / perPage);

  const buttons = pageItems.map(item => {
    const pin = item.is_popular ? '📌 ' : '';
    const label = `${pin}${item.name} (${item.quantity} ${item.unit})`;
    return [Markup.button.callback(label, `pick_item_${item.id}`)];
  });

  // Навигация
  const nav = [];
  if (page > 0) nav.push(Markup.button.callback('◀️', `items_page_${page - 1}`));
  if (page < totalPages - 1) nav.push(Markup.button.callback('▶️', `items_page_${page + 1}`));
  if (nav.length > 0) buttons.push(nav);

  // Поиск
  buttons.push([Markup.button.callback('🔍 Поиск по названию', 'search_item')]);
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);

  return Markup.inlineKeyboard(buttons);
}

// Список подразделений
function getDeptButtons(depts, page = 0) {
  const perPage = 4;
  const start = page * perPage;
  const pageDepts = depts.slice(start, start + perPage);
  const totalPages = Math.ceil(depts.length / perPage);

  const buttons = pageDepts.map(dept => {
    return [Markup.button.callback(dept.name, `pick_dept_${dept.id}`)];
  });

  // Навигация
  const nav = [];
  if (page > 0) nav.push(Markup.button.callback('◀️', `depts_page_${page - 1}`));
  if (page < totalPages - 1) nav.push(Markup.button.callback('▶️', `depts_page_${page + 1}`));
  if (nav.length > 0) buttons.push(nav);

  // Поиск
  buttons.push([Markup.button.callback('🔍 Поиск по названию', 'search_dept')]);
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);

  return Markup.inlineKeyboard(buttons);
}

// Кнопки количества: 1, 2, 3, 4, 8, 12
function getQuantityButtons() {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback('1', 'qty_1'),
      Markup.button.callback('2', 'qty_2'),
      Markup.button.callback('3', 'qty_3'),
    ],
    [
      Markup.button.callback('4', 'qty_4'),
      Markup.button.callback('8', 'qty_8'),
      Markup.button.callback('12', 'qty_12'),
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
  const perPage = 4;
  const start = page * perPage;
  const totalPages = Math.ceil(items.length / perPage);
  
  // Проверяем есть ли закреплённые
  const hasPopular = items.some(i => i.is_popular);
  const header = hasPopular ? '📌 Закреплённые товары вверху списка\n\n' : '';
  
  return `📦 <b>Выберите товар</b>\n\n` +
    header +
    `Стр. ${page + 1} из ${totalPages || 1} (всего: ${items.length})`;
}

function buildQuantityMessage(item) {
  return `📦 Выбрано: <b>${escapeHtml(item.name)}</b>\n` +
    `📊 Остаток: <b>${item.quantity} ${escapeHtml(item.unit)}</b>\n\n` +
    `Выберите количество:`;
}

function buildDeptSelectionMessage(item, qty, depts, page = 0) {
  const perPage = 4;
  const start = page * perPage;
  const totalPages = Math.ceil(depts.length / perPage);

  return `📦 <b>${escapeHtml(item.name)}</b> — <b>${qty} ${escapeHtml(item.unit)}</b>\n\n` +
    `🏢 Выберите подразделение:\n` +
    `Стр. ${page + 1} из ${totalPages || 1} (всего: ${depts.length})`;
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
    `/receive — поступление на склад\n` +
    `/pin — закрепить товар\n` +
    `/unpin — снять закрепление\n` +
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
    `📦 <b>Передать ТМЦ</b> — оформить передачу\n` +
    `📊 <b>Мои последние передачи</b> — история\n\n` +
    (ctx.from.id === config.OWNER_ID ? 
    `🔑 <b>Команды владельца:</b>\n` +
    `/receive — поступление на склад\n` +
    `/pin — закрепить товар (📌)\n` +
    `/unpin — снять закрепление\n` +
    `/report — отчёт за период\n` +
    `/additem — добавить товар\n` +
    `/adddept — добавить подразделение\n` +
    `/balance — остатки на складе\n` +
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

// Поступление на склад
bot.hears('📥 Поступление на склад', async (ctx) => {
  if (!isOwner(ctx)) return;
  
  const items = nomenclatureModel.getAllItems();
  if (items.length === 0) {
    ctx.reply('📭 Номенклатура пуста. Добавьте товары через /additem');
    return;
  }

  ctx.session.receiptWizard = {
    step: 'select_item',
    itemPage: 0,
  };

  await ctx.reply(
    `📥 <b>Поступление на склад</b>\n\nВыберите товар:`,
    { parse_mode: 'HTML', ...getReceiptItemButtons(items, 0) }
  );
});

// Закрепить товар
bot.hears('📌 Закрепить товар', async (ctx) => {
  if (!isOwner(ctx)) return;
  
  const items = nomenclatureModel.getAllItems();
  if (items.length === 0) {
    ctx.reply('📭 Номенклатура пуста.');
    return;
  }

  ctx.session.pinWizard = { step: 'select', action: 'pin' };
  await ctx.reply(
    `📌 <b>Закрепление товара</b>\n\nВыберите товар для закрепления:\n(📌 — уже закреплён)`,
    { parse_mode: 'HTML', ...getPinButtons(items) }
  );
});

// Снять закрепление
bot.hears('📌 Снять закрепление', async (ctx) => {
  if (!isOwner(ctx)) return;
  
  const items = nomenclatureModel.getPopularItems();
  if (items.length === 0) {
    ctx.reply('📭 Нет закреплённых товаров.');
    return;
  }

  ctx.session.pinWizard = { step: 'select', action: 'unpin' };
  await ctx.reply(
    `📌 <b>Снятие закрепления</b>\n\nВыберите товар:`,
    { parse_mode: 'HTML', ...getPinButtons(items) }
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
    const pin = item.is_popular ? '📌 ' : '';
    message += `${status} ${pin}${escapeHtml(item.name)}: ${item.quantity} ${escapeHtml(item.unit)}\n`;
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
    const pin = item.is_popular ? '📌 ' : '';
    message += `${status} ${pin}${escapeHtml(item.name)}: ${item.quantity} ${escapeHtml(item.unit)}\n`;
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

// Закрепить/открепить товар
bot.command('pin', async (ctx) => {
  if (!isOwner(ctx)) return;
  const items = nomenclatureModel.getAllItems();
  if (items.length === 0) { ctx.reply('📭 Номенклатура пуста.'); return; }
  ctx.session.pinWizard = { step: 'select', action: 'pin' };
  await ctx.reply(
    `📌 <b>Закрепление товара</b>\n\nВыберите товар:\n(📌 — уже закреплён)`,
    { parse_mode: 'HTML', ...getPinButtons(items) }
  );
});

bot.command('unpin', async (ctx) => {
  if (!isOwner(ctx)) return;
  const items = nomenclatureModel.getPopularItems();
  if (items.length === 0) { ctx.reply('📭 Нет закреплённых товаров.'); return; }
  ctx.session.pinWizard = { step: 'select', action: 'unpin' };
  await ctx.reply(
    `📌 <b>Снятие закрепления</b>\n\nВыберите товар:`,
    { parse_mode: 'HTML', ...getPinButtons(items) }
  );
});

// Поступление на склад
bot.command('receive', async (ctx) => {
  if (!isOwner(ctx)) return;
  const items = nomenclatureModel.getAllItems();
  if (items.length === 0) { ctx.reply('📭 Номенклатура пуста.'); return; }
  ctx.session.receiptWizard = { step: 'select_item', itemPage: 0 };
  await ctx.reply(
    `📥 <b>Поступление на склад</b>\n\nВыберите товар:`,
    { parse_mode: 'HTML', ...getReceiptItemButtons(items, 0) }
  );
});

// Перезаполнение БД
bot.command('seed', (ctx) => {
  if (!isOwner(ctx)) return;
  
  try {
    autoSeed();
    const itemCount = db.prepare('SELECT COUNT(*) as count FROM nomenclature').get().count;
    const deptCount = db.prepare('SELECT COUNT(*) as count FROM departments').get().count;
    ctx.reply(
      `✅ БД заполнена!\n\n` +
      `📦 Товаров: ${itemCount}\n` +
      `🏢 Подразделений: ${deptCount}`
    );
  } catch (err) {
    ctx.reply('❌ Ошибка: ' + err.message);
  }
});

// ==========================================
// CALLBACK: ВЫБОР ТОВАРА (передача)
// ==========================================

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

bot.action('search_item', (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  wiz.step = 'typing_item_search';
  wiz.searchMode = 'item';
  ctx.answerCbQuery('Введите название товара');
  ctx.editMessageText('🔍 <b>Поиск товара</b>\n\nВведите название:', { parse_mode: 'HTML' });
});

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

// ==========================================
// CALLBACK: ВЫБОР КОЛИЧЕСТВА (1, 2, 3, 4, 8, 12)
// ==========================================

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

// ==========================================
// CALLBACK: ВЫБОР ПОДРАЗДЕЛЕНИЯ
// ==========================================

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

bot.action('search_dept', (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  wiz.step = 'typing_dept_search';
  wiz.searchMode = 'dept';
  ctx.answerCbQuery('Введите название подразделения');
  ctx.editMessageText('🔍 <b>Поиск подразделения</b>\n\nВведите название:', { parse_mode: 'HTML' });
});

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

// ==========================================
// CALLBACK: ПОДТВЕРЖДЕНИЕ ПЕРЕДАЧИ
// ==========================================

bot.action('confirm_transfer', async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz || wiz.step !== 'confirm') return ctx.answerCbQuery();

  const now = helpers.getCurrentDateTime();
  const userName = `${ctx.from.first_name}${ctx.from.last_name ? ' ' + ctx.from.last_name : ''}`;
  const userUsername = ctx.from.username ? `@${ctx.from.username}` : '';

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

  nomenclatureModel.updateItemQuantity(wiz.selectedItem.id, -wiz.quantity);

  const monitoringMessage = 
    `📦 <b>РАСХОД</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `📋 <b>${escapeHtml(wiz.selectedItem.name)}</b>\n` +
    `📊 <b>${wiz.quantity} ${escapeHtml(wiz.selectedItem.unit)}</b>\n` +
    `🏢 <b>${escapeHtml(wiz.selectedDepartment.name)}</b>\n` +
    `👤 ${escapeHtml(userName)} ${userUsername}\n` +
    `🕐 ${now}\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `№ ${transactionId}`;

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
// CALLBACK: ЗАКРЕПЛЕНИЕ ТОВАРА
// ==========================================

function getPinButtons(items) {
  const buttons = items.map(item => {
    const pin = item.is_popular ? '📌 ' : '';
    return [Markup.button.callback(`${pin}${item.name}`, `pin_item_${item.id}`)];
  });
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
  return Markup.inlineKeyboard(buttons);
}

bot.action(/pin_item_(\d+)/, (ctx) => {
  const pinWiz = ctx.session.pinWizard;
  if (!pinWiz) return ctx.answerCbQuery();

  const itemId = parseInt(ctx.match[1]);
  const item = nomenclatureModel.getItemById(itemId);
  if (!item) { ctx.answerCbQuery('❌ Не найден'); return; }

  const newValue = nomenclatureModel.togglePopular(itemId);
  const action = newValue ? 'закреплён 📌' : 'снят 📌';
  
  ctx.answerCbQuery(`✅ ${item.name} ${action}`);
  ctx.editMessageText(`✅ <b>${escapeHtml(item.name)}</b> — ${action}`, { parse_mode: 'HTML' });
  
  ctx.session.pinWizard = null;
  const keyboard = isOwner(ctx) ? getOwnerMenu() : getMainMenu();
  ctx.reply('Готово!', keyboard);
});

// ==========================================
// CALLBACK: ПОСТУПЛЕНИЕ НА СКЛАД
// ==========================================

function getReceiptItemButtons(items, page = 0) {
  const perPage = 4;
  const start = page * perPage;
  const pageItems = items.slice(start, start + perPage);
  const totalPages = Math.ceil(items.length / perPage);

  const buttons = pageItems.map(item => {
    return [Markup.button.callback(`${item.name}`, `receipt_item_${item.id}`)];
  });

  const nav = [];
  if (page > 0) nav.push(Markup.button.callback('◀️', `receipt_items_page_${page - 1}`));
  if (page < totalPages - 1) nav.push(Markup.button.callback('▶️', `receipt_items_page_${page + 1}`));
  if (nav.length > 0) buttons.push(nav);

  buttons.push([Markup.button.callback('🔍 Поиск', 'receipt_search_item')]);
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);

  return Markup.inlineKeyboard(buttons);
}

bot.action(/receipt_item_(\d+)/, (ctx) => {
  const rw = ctx.session.receiptWizard;
  if (!rw || rw.step !== 'select_item') return ctx.answerCbQuery();

  const itemId = parseInt(ctx.match[1]);
  const item = nomenclatureModel.getItemById(itemId);
  if (!item) { ctx.answerCbQuery('❌ Не найден'); return; }

  rw.selectedItem = item;
  rw.step = 'input_quantity';
  ctx.answerCbQuery(`✅ ${item.name}`);

  ctx.editMessageText(
    `📥 <b>Поступление</b>\n\n` +
    `Товар: <b>${escapeHtml(item.name)}</b>\n` +
    `Текущий остаток: ${item.quantity} ${escapeHtml(item.unit)}\n\n` +
    `Введите количество поступления:`,
    { parse_mode: 'HTML' }
  );
});

bot.action(/receipt_items_page_(\d+)/, (ctx) => {
  const rw = ctx.session.receiptWizard;
  if (!rw) return ctx.answerCbQuery();
  const page = parseInt(ctx.match[1]);
  rw.itemPage = page;
  ctx.answerCbQuery();
  const items = nomenclatureModel.getAllItems();
  ctx.editMessageText(
    `📥 <b>Поступление на склад</b>\n\nВыберите товар:`,
    { parse_mode: 'HTML', ...getReceiptItemButtons(items, page) }
  );
});

bot.action('receipt_search_item', (ctx) => {
  const rw = ctx.session.receiptWizard;
  if (!rw) return ctx.answerCbQuery();
  rw.step = 'typing_search';
  ctx.answerCbQuery('Введите название');
  ctx.editMessageText('🔍 <b>Поиск товара</b>\n\nВведите название:', { parse_mode: 'HTML' });
});

// ==========================================
// ОТМЕНА
// ==========================================

bot.action('cancel_wizard', (ctx) => {
  resetWizard(ctx);
  ctx.answerCbQuery();
  const isOwnerUser = ctx.from.id === config.OWNER_ID;
  const keyboard = isOwnerUser ? getOwnerMenu() : getMainMenu();
  try { ctx.editMessageText('❌ Операция отменена.'); } catch (e) {}
  ctx.reply('Выберите действие:', keyboard);
});

// ==========================================
// ТЕКСТОВЫЕ ОБРАБОТЧИКИ
// ==========================================

bot.on('text', async (ctx) => {
  if (!ctx.session) ctx.session = {};
  const text = ctx.message.text;

  // === Поиск товара (передача ТМЦ) ===
  if (ctx.session.wizard?.step === 'typing_item_search') {
    const results = nomenclatureModel.searchNomenclature(text, 8);
    if (results.length === 0) {
      ctx.reply(`😔 Ничего не найдено. Попробуйте другое название:`);
      return;
    }
    ctx.session.wizard.step = 'select_item';
    const buttons = results.map(item => {
      const pin = item.is_popular ? '📌 ' : '';
      return [Markup.button.callback(`${pin}${item.name} (${item.quantity} ${item.unit})`, `pick_item_${item.id}`)];
    });
    buttons.push([Markup.button.callback('📋 Все товары', 'show_all_items')]);
    buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
    ctx.reply(`🔍 Найдено: <b>${results.length}</b>`, { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) });
    return;
  }

  // === Ввод количества (передача) ===
  if (ctx.session.wizard?.step === 'typing_quantity') {
    const qty = parseFloat(text.replace(',', '.'));
    const wiz = ctx.session.wizard;
    if (isNaN(qty) || qty <= 0) { ctx.reply('⚠️ Введите число (больше 0)'); return; }
    if (qty > wiz.selectedItem.quantity) {
      ctx.reply(`⚠️ Максимум: ${wiz.selectedItem.quantity} ${wiz.selectedItem.unit}`);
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

  // === Поиск подразделения (из режима поиска) ===
  if (ctx.session.wizard?.step === 'typing_dept_search') {
    const results = departmentsModel.searchDepartments(text, 8);
    if (results.length === 0) {
      ctx.reply(`😔 Ничего не найдено. Попробуйте другое название:`);
      return;
    }
    ctx.session.wizard.step = 'select_department';
    const buttons = results.map(dept => [Markup.button.callback(dept.name, `pick_dept_${dept.id}`)]);
    buttons.push([Markup.button.callback('📋 Все подразделения', 'show_all_depts')]);
    buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
    ctx.reply(`🔍 Найдено: <b>${results.length}</b>`, { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) });
    return;
  }

  // === Автоматический поиск подразделения при вводе текста на шаге select_department ===
  if (ctx.session.wizard?.step === 'select_department') {
    const results = departmentsModel.searchDepartments(text, 8);
    if (results.length === 0) {
      ctx.reply(`😔 Ничего не найдено по "${escapeHtml(text)}". Попробуйте другое название:`);
      return;
    }
    const buttons = results.map(dept => [Markup.button.callback(dept.name, `pick_dept_${dept.id}`)]);
    buttons.push([Markup.button.callback('📋 Все подразделения', 'show_all_depts')]);
    buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
    ctx.reply(`🔍 Найдено: <b>${results.length}</b>`, { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) });
    return;
  }

  // === Автоматический поиск товара при вводе текста на шаге select_item ===
  if (ctx.session.wizard?.step === 'select_item') {
    const results = nomenclatureModel.searchNomenclature(text, 8);
    if (results.length === 0) {
      ctx.reply(`😔 Ничего не найдено по "${escapeHtml(text)}". Попробуйте другое название:`);
      return;
    }
    const buttons = results.map(item => {
      const pin = item.is_popular ? '📌 ' : '';
      return [Markup.button.callback(`${pin}${item.name} (${item.quantity} ${item.unit})`, `pick_item_${item.id}`)];
    });
    buttons.push([Markup.button.callback('📋 Все товары', 'show_all_items')]);
    buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
    ctx.reply(`🔍 Найдено: <b>${results.length}</b>`, { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) });
    return;
  }

  // === Поступление на склад: ввод количества ===
  if (ctx.session.receiptWizard?.step === 'input_quantity') {
    const qty = parseFloat(text.replace(',', '.'));
    if (isNaN(qty) || qty <= 0) { ctx.reply('⚠️ Введите число (больше 0)'); return; }
    
    const rw = ctx.session.receiptWizard;
    const userName = `${ctx.from.first_name}${ctx.from.last_name ? ' ' + ctx.from.last_name : ''}`;
    const userUsername = ctx.from.username ? `@${ctx.from.username}` : '';

    // Увеличиваем остаток
    nomenclatureModel.updateItemQuantity(rw.selectedItem.id, qty);

    // Создаём запись о поступлении
    const receiptId = receiptsModel.createReceipt({
      itemId: rw.selectedItem.id,
      itemName: rw.selectedItem.name,
      quantity: qty,
      receivedById: ctx.from.id,
      receivedByName: userName,
      receivedByUsername: userUsername,
    });

    // Сообщение в канал мониторинга
    const now = helpers.getCurrentDateTime();
    const monitoringMessage = 
      `📥 <b>ПРИХОД</b>\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `📋 <b>${escapeHtml(rw.selectedItem.name)}</b>\n` +
      `📊 <b>+${qty} ${escapeHtml(rw.selectedItem.unit)}</b>\n` +
      `👤 ${escapeHtml(userName)} ${userUsername}\n` +
      `🕐 ${now}\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `№ ${receiptId}`;

    if (config.MONITORING_CHAT_ID) {
      try {
        await bot.telegram.sendMessage(config.MONITORING_CHAT_ID, monitoringMessage, { parse_mode: 'HTML' });
      } catch (err) {
        console.error('Ошибка отправки в канал мониторинга:', err.message);
      }
    }

    const newQuantity = rw.selectedItem.quantity + qty;
    ctx.reply(
      `✅ <b>Поступление оформлено!</b>\n\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `📋 ТМЦ: ${escapeHtml(rw.selectedItem.name)}\n` +
      `📊 Поступило: <b>+${qty} ${escapeHtml(rw.selectedItem.unit)}</b>\n` +
      `📦 Остаток: <b>${newQuantity} ${escapeHtml(rw.selectedItem.unit)}</b>\n` +
      `🕐 ${now}\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `№ операции: ${receiptId}`,
      { parse_mode: 'HTML' }
    );

    ctx.session.receiptWizard = null;
    const keyboard = isOwner(ctx) ? getOwnerMenu() : getMainMenu();
    ctx.reply('Что дальше?', keyboard);
    return;
  }

  // === Поступление: поиск товара (из режима поиска) ===
  if (ctx.session.receiptWizard?.step === 'typing_search') {
    const results = nomenclatureModel.searchNomenclature(text, 8);
    if (results.length === 0) {
      ctx.reply(`😔 Ничего не найдено.`);
      return;
    }
    ctx.session.receiptWizard.step = 'select_item';
    const buttons = results.map(item => [Markup.button.callback(item.name, `receipt_item_${item.id}`)]);
    buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
    ctx.reply(`🔍 Найдено: <b>${results.length}</b>`, { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) });
    return;
  }

  // === Поступление: автоматический поиск при вводе текста ===
  if (ctx.session.receiptWizard?.step === 'select_item') {
    const results = nomenclatureModel.searchNomenclature(text, 8);
    if (results.length === 0) {
      ctx.reply(`😔 Ничего не найдено по "${escapeHtml(text)}". Попробуйте другое название:`);
      return;
    }
    const buttons = results.map(item => [Markup.button.callback(item.name, `receipt_item_${item.id}`)]);
    buttons.push([Markup.button.callback('📋 Все товары', 'show_all_receipt_items')]);
    buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
    ctx.reply(`🔍 Найдено: <b>${results.length}</b>`, { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) });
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

  // === Add Item Wizard (БЕЗ единицы измерения — всегда "шт") ===
  if (ctx.session.addItemWizard) {
    const wiz = ctx.session.addItemWizard;
    
    if (wiz.step === 'name') {
      wiz.name = text;
      wiz.step = 'quantity';
      ctx.reply('📊 Начальное количество на складе (0 если нет):');
      return;
    }
    if (wiz.step === 'quantity') {
      const qty = parseFloat(text.replace(',', '.'));
      if (isNaN(qty) || qty < 0) { ctx.reply('⚠️ Введите число'); return; }
      try {
        nomenclatureModel.addItem(wiz.name, 'шт', qty); // Всегда "шт"!
        ctx.session.addItemWizard = null;
        ctx.reply(
          `✅ Товар добавлен!\n\n📦 ${wiz.name}\n📏 шт\n📊 ${qty}`,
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

// Показать все товары при поступлении (callback)
bot.action('show_all_receipt_items', (ctx) => {
  const rw = ctx.session.receiptWizard;
  if (!rw) return ctx.answerCbQuery();
  rw.step = 'select_item';
  rw.itemPage = 0;
  ctx.answerCbQuery();
  const items = nomenclatureModel.getAllItems();
  ctx.editMessageText(
    `📥 <b>Поступление на склад</b>\n\nВыберите товар:`,
    { parse_mode: 'HTML', ...getReceiptItemButtons(items, 0) }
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

// ==========================================
// АВТОЗАПОЛНЕНИЕ БД ПРИ СТАРТЕ
// ==========================================

function autoSeed() {
  const itemCount = db.prepare('SELECT COUNT(*) as count FROM nomenclature').get().count;
  const deptCount = db.prepare('SELECT COUNT(*) as count FROM departments').get().count;

  if (itemCount === 0 && deptCount === 0) {
    console.log('🌱 БД пуста — запускаю автозаполнение...');
    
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

    const insertDept = db.prepare('INSERT OR IGNORE INTO departments (name) VALUES (?)');
    const insertDepts = db.transaction((depts) => {
      for (const dept of depts) insertDept.run(dept);
    });
    insertDepts(departments);
    console.log(`  ✅ Подразделений: ${departments.length}`);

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

    const insertItem = db.prepare('INSERT OR IGNORE INTO nomenclature (name, unit, quantity) VALUES (?, ?, ?)');
    const insertItems = db.transaction((items) => {
      for (const item of items) insertItem.run(item.name, 'шт', item.qty);
    });
    insertItems(items);
    console.log(`  ✅ Товаров: ${items.length}`);
    console.log('✅ Автозаполнение завершено!');
  } else {
    console.log(`📦 БД уже заполнена: ${itemCount} товаров, ${deptCount} подразделений`);
  }
}

// Запускаем автозаполнение
autoSeed();

bot.launch().then(() => {
  console.log('✅ Бот запущен!');
  console.log(`👤 Владелец: ${config.OWNER_ID || 'не задан'}`);
  console.log(`📢 Канал мониторинга: ${config.MONITORING_CHAT_ID || 'не задан'}`);
});

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
