const { Telegraf, Markup } = require('telegraf');
const config = require('./config');
const { initDatabase, pool } = require('./database');
const nomenclatureModel = require('./models/nomenclature');
const departmentsModel = require('./models/departments');
const transactionsModel = require('./models/transactions');
const receiptsModel = require('./models/receipts');
const helpers = require('./utils/helpers');

// Проверка конфигурации
if (!config.BOT_TOKEN) {
  console.error('❌ Ошибка: BOT_TOKEN не задан!');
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

// Владелец — полные права (добавление/удаление товаров, подразделений, управление админами)
function isOwner(ctx) {
  return ctx.from.id === config.OWNER_ID;
}

// Администратор — отчёты, приёмка, остатки, экспорт (но НЕ управление товарами/подразделениями)
function isAdmin(ctx) {
  return ctx.from.id === config.OWNER_ID || config.ADMIN_IDS.includes(ctx.from.id);
}

// Получить меню в зависимости от роли
function getMenu(ctx) {
  if (isOwner(ctx)) return getOwnerMenu();
  if (isAdmin(ctx)) return getAdminMenu();
  return getMainMenu();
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
  ctx.session.deleteWizard = null;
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
    ['📋 Товары списком', '📋 Подразд. списком'],
    ['📌 Закрепить товар', '📌 Снять закрепление'],
    ['🗑 Удалить товар', '🗑 Удалить подразделение'],
    ['📥 Экспорт в CSV'],
  ]).resize();
}

function getAdminMenu() {
  return Markup.keyboard([
    ['📦 Передать ТМЦ', '📥 Поступление на склад'],
    ['📊 Мои последние передачи'],
    ['📋 Отчёт за сегодня', '📋 Отчёт за неделю'],
    ['📋 Отчёт за месяц', '📋 Отчёт произвольный'],
    ['🗃 Остатки на складе'],
    ['📥 Экспорт в CSV'],
  ]).resize();
}

function getCancelButton() {
  return Markup.keyboard([['❌ Отмена']]).resize();
}

// ==========================================
// INLINE КЛАВИАТУРЫ
// ==========================================

function getItemButtons(items, page = 0, selectedItems = []) {
  let pageItems, totalPages;
  if (page === 0) {
    pageItems = items.slice(0, 4);
    const remaining = items.slice(4);
    totalPages = remaining.length > 0 ? 2 : 1;
  } else {
    const remaining = items.slice(4);
    const start = (page - 1) * 8;
    pageItems = remaining.slice(start, start + 8);
    totalPages = 1 + Math.ceil(remaining.length / 8);
  }

  const buttons = pageItems.map(item => {
    const pin = item.is_popular ? '📌 ' : '';
    // Проверяем выбран ли этот товар
    const isSelected = selectedItems.some(si => si.item.id === item.id);
    const mark = isSelected ? '✅ ' : '';
    return [Markup.button.callback(`${mark}${pin}${item.name} (${item.quantity} ${item.unit})`, `pick_item_${item.id}`)];
  });

  const nav = [];
  if (page > 0) nav.push(Markup.button.callback('◀️', `items_page_${page - 1}`));
  if (page < totalPages - 1) nav.push(Markup.button.callback('▶️', `items_page_${page + 1}`));
  if (nav.length > 0) buttons.push(nav);
  
  // Если есть выбранные товары - показываем кнопку перехода к подразделению
  if (selectedItems.length > 0) {
    buttons.push([Markup.button.callback(`➡️ Перейти к подразделению (${selectedItems.length})`, 'goto_department')]);
  }
  
  buttons.push([Markup.button.callback('🔍 Поиск', 'search_item')]);
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
  return Markup.inlineKeyboard(buttons);
}

function getDeptButtons(depts, page = 0) {
  const perPage = 4;
  const pageDepts = depts.slice(page * perPage, (page + 1) * perPage);
  const totalPages = Math.ceil(depts.length / perPage);
  const buttons = pageDepts.map(d => [Markup.button.callback(d.name, `pick_dept_${d.id}`)]);
  const nav = [];
  if (page > 0) nav.push(Markup.button.callback('◀️', `depts_page_${page - 1}`));
  if (page < totalPages - 1) nav.push(Markup.button.callback('▶️', `depts_page_${page + 1}`));
  if (nav.length > 0) buttons.push(nav);
  buttons.push([Markup.button.callback('🔍 Поиск', 'search_dept')]);
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
  return Markup.inlineKeyboard(buttons);
}

function getQuantityButtons() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('1', 'qty_1'), Markup.button.callback('2', 'qty_2'), Markup.button.callback('3', 'qty_3')],
    [Markup.button.callback('4', 'qty_4'), Markup.button.callback('8', 'qty_8'), Markup.button.callback('12', 'qty_12')],
    [Markup.button.callback('✏️ Своё количество', 'qty_custom')],
    [Markup.button.callback('◀️ Назад', 'back_to_items')],
    [Markup.button.callback('❌ Отмена', 'cancel_wizard')],
  ]);
}

function getConfirmButtons() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('✅ Подтвердить', 'confirm_transfer')],
    [Markup.button.callback('➕ Добавить товар', 'add_more_items')],
    [Markup.button.callback('💬 Комментарии', 'add_comment')],
    [Markup.button.callback('◀️ Назад', 'back_to_depts')],
    [Markup.button.callback('❌ Отмена', 'cancel_wizard')],
  ]);
}

function getPinButtons(items) {
  const buttons = items.map(i => [Markup.button.callback(`${i.is_popular ? '📌 ' : ''}${i.name}`, `pin_item_${i.id}`)]);
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
  return Markup.inlineKeyboard(buttons);
}

function getDeleteDeptButtons(depts, page = 0) {
  const perPage = 6;
  const start = page * perPage;
  const pageDepts = depts.slice(start, start + perPage);
  const totalPages = Math.ceil(depts.length / perPage);
  
  const buttons = pageDepts.map(d => [Markup.button.callback(d.name, `delete_dept_${d.id}`)]);
  
  const nav = [];
  if (page > 0) nav.push(Markup.button.callback('◀️', `delete_depts_page_${page - 1}`));
  if (page < totalPages - 1) nav.push(Markup.button.callback('▶️', `delete_depts_page_${page + 1}`));
  if (nav.length > 0) buttons.push(nav);
  
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
  return buttons;
}

function buildDeleteDeptMessage(depts, page = 0) {
  const perPage = 6;
  const totalPages = Math.ceil(depts.length / perPage);
  return `🗑 <b>Удаление подразделения</b>\n\nСтр. ${page + 1} из ${totalPages} (всего: ${depts.length})\n\nВыберите подразделение для удаления:`;
}

function getReceiptItemButtons(items, page = 0) {
  const perPage = 4;
  const pageItems = items.slice(page * perPage, (page + 1) * perPage);
  const totalPages = Math.ceil(items.length / perPage);
  const buttons = pageItems.map(i => [Markup.button.callback(i.name, `receipt_item_${i.id}`)]);
  const nav = [];
  if (page > 0) nav.push(Markup.button.callback('◀️', `receipt_items_page_${page - 1}`));
  if (page < totalPages - 1) nav.push(Markup.button.callback('▶️', `receipt_items_page_${page + 1}`));
  if (nav.length > 0) buttons.push(nav);
  buttons.push([Markup.button.callback('🔍 Поиск', 'receipt_search_item')]);
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
  return Markup.inlineKeyboard(buttons);
}

// ==========================================
// СООБЩЕНИЯ
// ==========================================

function buildItemSelectionMessage(items, page = 0, selectedItems = []) {
  const pinned = items.filter(i => i.is_popular);
  const remaining = items.slice(4);
  const totalPages = remaining.length > 0 ? 1 + Math.ceil(remaining.length / 8) : 1;
  const header = pinned.length > 0 ? '📌 Закреплённые вверху, далее по расходу\n\n' : '🔥 Сначала самые расходуемые\n\n';
  
  let message = `📦 <b>Выберите товар</b>\n\n${header}Стр. ${page + 1} из ${totalPages} (всего: ${items.length})`;
  
  // Если есть выбранные товары - показываем их список
  if (selectedItems.length > 0) {
    message += `\n\n<b>Выбрано:</b>\n`;
    selectedItems.forEach((si, idx) => {
      message += `${idx + 1}. ${escapeHtml(si.item.name)} — ${si.quantity} ${escapeHtml(si.item.unit)}\n`;
    });
  }
  
  return message;
}

function buildQuantityMessage(item) {
  return `📦 Выбрано: <b>${escapeHtml(item.name)}</b>\n📊 Остаток: <b>${item.quantity} ${escapeHtml(item.unit)}</b>\n\nВыберите количество:`;
}

function buildDeptSelectionMessage(selectedItems, depts, page = 0) {
  const totalPages = Math.ceil(depts.length / 4);
  
  let message = `🏢 <b>Выберите подразделение</b>\n\nСтр. ${page + 1} из ${totalPages || 1} (всего: ${depts.length})\n\n`;
  message += `<b>Выбрано товаров (${selectedItems.length}):</b>\n`;
  selectedItems.forEach((si, idx) => {
    message += `${idx + 1}. ${escapeHtml(si.item.name)} — ${si.quantity} ${escapeHtml(si.item.unit)}\n`;
  });
  
  return message;
}

// ==========================================
// КОМАНДЫ
// ==========================================

bot.start((ctx) => {
  const isAdminUser = isAdmin(ctx);
  let menu;
  if (isOwner(ctx)) {
    menu = getOwnerMenu();
  } else if (isAdminUser) {
    menu = getAdminMenu();
  } else {
    menu = getMainMenu();
  }
  
  let commands = '';
  if (isOwner(ctx)) {
    commands = `\n🔑 Команды:\n/receive — поступление\n/report — отчёт\n/balance — остатки\n/export — CSV\n/pin — закрепить\n/unpin — снять\n/additem — товар\n/adddept — подразделение\n/deleteitem — удалить товар\n/deletedept — удалить подразделение\n/admins — администраторы\n`;
  } else if (isAdminUser) {
    commands = `\n🔑 Команды:\n/receive — поступление\n/report — отчёт\n/balance — остатки\n/export — CSV\n`;
  }
  
  ctx.reply(
    `👋 Добро пожаловать, ${ctx.from.first_name}!\n\n🤖 Бот складского учёта ТМЦ\n\n📦 Нажмите «Передать ТМЦ»\n` + commands,
    menu
  );
});

bot.help((ctx) => {
  const isAdminUser = isAdmin(ctx);
  ctx.reply(
    `📖 <b>Справка:</b>\n\n📦 Передать ТМЦ — оформить передачу\n📊 Мои последние передачи — история\n\n` +
    (isAdminUser ? `🔑 <b>Команды:</b>\n/receive, /report, /balance, /export\n` + (isOwner(ctx) ? `/pin, /unpin, /additem, /adddept, /deleteitem, /deletedept, /admins\n` : '') : ''),
    { parse_mode: 'HTML' }
  );
});

// ==========================================
// КНОПКИ МЕНЮ
// ==========================================

bot.hears('📦 Передать ТМЦ', async (ctx) => {
  const items = await nomenclatureModel.getItemsForWizard();
  if (items.length === 0) { ctx.reply('📭 Номенклатура пуста.'); return; }
  ctx.session.wizard = { 
    step: 'select_item', 
    itemPage: 0, 
    deptPage: 0,
    selectedItems: [], // Массив выбранных товаров: [{item, quantity}, ...]
    comment: '' // Комментарий к передаче
  };
  await ctx.reply(buildItemSelectionMessage(items, 0), { parse_mode: 'HTML', ...getItemButtons(items, 0) });
});

bot.hears('📥 Поступление на склад', async (ctx) => {
  if (!isAdmin(ctx)) return;
  const items = await nomenclatureModel.getAllItems();
  if (items.length === 0) { ctx.reply('📭 Номенклатура пуста.'); return; }
  ctx.session.receiptWizard = { step: 'select_item', itemPage: 0 };
  await ctx.reply(`📥 <b>Поступление</b>\n\nВыберите товар:`, { parse_mode: 'HTML', ...getReceiptItemButtons(items, 0) });
});

bot.hears('📌 Закрепить товар', async (ctx) => {
  if (!isOwner(ctx)) return;
  const items = await nomenclatureModel.getAllItems();
  if (items.length === 0) { ctx.reply('📭 Пусто.'); return; }
  ctx.session.pinWizard = { action: 'pin' };
  await ctx.reply(`📌 <b>Закрепление</b>\n\nВыберите товар:`, { parse_mode: 'HTML', ...getPinButtons(items) });
});

bot.hears('📌 Снять закрепление', async (ctx) => {
  if (!isOwner(ctx)) return;
  const items = await nomenclatureModel.getPopularItems();
  if (items.length === 0) { ctx.reply('📭 Нет закреплённых.'); return; }
  ctx.session.pinWizard = { action: 'unpin' };
  await ctx.reply(`📌 <b>Снятие</b>\n\nВыберите:`, { parse_mode: 'HTML', ...getPinButtons(items) });
});

bot.hears('❌ Отмена', (ctx) => {
  resetWizard(ctx);
  ctx.reply('❌ Отменено.', getMenu(ctx));
});

bot.hears('📊 Мои последние передачи', async (ctx) => {
  const result = await pool.query('SELECT * FROM transactions WHERE issued_by_id = $1 ORDER BY created_at DESC LIMIT 10', [ctx.from.id]);
  if (result.rows.length === 0) { ctx.reply('📭 Нет передач.'); return; }
  let msg = '📊 <b>Ваши последние передачи:</b>\n\n';
  result.rows.forEach((t, i) => {
    msg += `${i + 1}. 📦 ${escapeHtml(t.item_name)} — ${t.quantity} шт → ${escapeHtml(t.department_name)}\n   🕐 ${helpers.formatDateTime(t.created_at)}\n\n`;
  });
  ctx.reply(msg, { parse_mode: 'HTML' });
});

bot.hears('📋 Отчёт за сегодня', async (ctx) => {
  if (!isAdmin(ctx)) return;
  await sendReport(ctx, helpers.getStartOfDay(0), helpers.getEndOfDay(0), '📋 Отчёт за сегодня');
});

bot.hears('📋 Отчёт за неделю', async (ctx) => {
  if (!isAdmin(ctx)) return;
  await sendReport(ctx, helpers.getStartOfDay(7), helpers.getEndOfDay(0), '📋 Отчёт за неделю');
});

bot.hears('📋 Отчёт за месяц', async (ctx) => {
  if (!isAdmin(ctx)) return;
  await sendReport(ctx, helpers.getStartOfMonth(0), helpers.getEndOfDay(0), '📋 Отчёт за месяц');
});

bot.hears('📋 Отчёт произвольный', (ctx) => {
  if (!isAdmin(ctx)) return;
  ctx.session.reportWizard = { step: 'start_date' };
  ctx.reply('📅 Начальная дата (ДД.ММ.ГГГГ):', getCancelButton());
});

bot.hears('🗃 Остатки на складе', async (ctx) => {
  if (!isAdmin(ctx)) return;
  const items = await nomenclatureModel.getAllItems();
  if (items.length === 0) { ctx.reply('📭 Пусто.'); return; }
  let msg = '🗃 <b>Остатки:</b>\n\n';
  items.forEach(i => {
    const s = i.quantity <= 0 ? '🔴' : i.quantity <= 5 ? '🟡' : '🟢';
    msg += `${s} ${i.is_popular ? '📌 ' : ''}${escapeHtml(i.name)}: ${i.quantity} ${escapeHtml(i.unit)}\n`;
  });
  ctx.reply(msg, { parse_mode: 'HTML' });
});

bot.hears('📥 Экспорт в CSV', async (ctx) => {
  if (!isAdmin(ctx)) return;
  const transactions = await transactionsModel.getAllTransactions(helpers.getStartOfMonth(1), helpers.getEndOfDay(0));
  if (transactions.length === 0) { ctx.reply('📭 Нет данных.'); return; }
  const buffer = Buffer.from(helpers.toCSV(transactions), 'utf-8');
  await ctx.replyWithDocument({ source: buffer, filename: `export_${new Date().toISOString().split('T')[0]}.csv` }, {
    caption: `📥 Экспорт: ${transactions.length} записей`
  });
});

bot.hears('⚙️ Добавить товар', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.addItemWizard = { step: 'name' };
  ctx.reply('➕ Название:', getCancelButton());
});

bot.hears('⚙️ Добавить подразделение', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.addDeptWizard = { step: 'name' };
  ctx.reply('➕ Название:', getCancelButton());
});

bot.hears('📋 Товары списком', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.bulkItemsWizard = true;
  ctx.reply(`📋 <b>Массовое добавление товаров</b>\n\nФормат (каждый товар с новой строки):\n<code>Название, количество</code>\n\nПример:\n<code>Тонер картридж TK-1200, 150\nТонер картридж TK-1170, 100\nТонер картридж TK-3200, 5</code>`, { parse_mode: 'HTML', ...getCancelButton() });
});

bot.hears('📋 Подразд. списком', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.bulkDeptsWizard = true;
  ctx.reply(`📋 <b>Массовое добавление подразделений</b>\n\nФормат (каждое подразделение с новой строки):\n<code>Название подразделения</code>\n\nПример:\n<code>Буровая бригада №1\nБуровая бригада №2\nЦех №1</code>`, { parse_mode: 'HTML', ...getCancelButton() });
});

bot.hears('🗑 Удалить товар', async (ctx) => {
  if (!isOwner(ctx)) return;
  const items = await nomenclatureModel.getAllItems();
  if (items.length === 0) { ctx.reply('📭 Нет товаров.'); return; }
  ctx.session.deleteWizard = { step: 'select', type: 'item' };
  const buttons = items.map(i => [Markup.button.callback(`${i.is_popular ? '📌 ' : ''}${i.name} (${i.quantity} ${i.unit})`, `delete_item_${i.id}`)]);
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
  await ctx.reply('🗑 <b>Удаление товара</b>\n\nВыберите товар для удаления:', { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) });
});

bot.hears('🗑 Удалить подразделение', async (ctx) => {
  if (!isOwner(ctx)) return;
  const depts = await departmentsModel.getAllDepartments();
  if (depts.length === 0) { ctx.reply('📭 Нет подразделений.'); return; }
  ctx.session.deleteWizard = { step: 'select', type: 'dept', page: 0 };
  const buttons = getDeleteDeptButtons(depts, 0);
  await ctx.reply(
    buildDeleteDeptMessage(depts, 0),
    { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) }
  );
});

// ==========================================
// SLASH КОМАНДЫ
// ==========================================

bot.command('balance', async (ctx) => {
  if (!isAdmin(ctx)) return;
  const items = await nomenclatureModel.getAllItems();
  if (items.length === 0) { ctx.reply('📭 Пусто.'); return; }
  let msg = '🗃 <b>Остатки:</b>\n\n';
  items.forEach(i => {
    const s = i.quantity <= 0 ? '🔴' : i.quantity <= 5 ? '🟡' : '🟢';
    msg += `${s} ${i.is_popular ? '📌 ' : ''}${escapeHtml(i.name)}: ${i.quantity} ${escapeHtml(i.unit)}\n`;
  });
  ctx.reply(msg, { parse_mode: 'HTML' });
});

bot.command('report', (ctx) => {
  if (!isAdmin(ctx)) return;
  ctx.session.reportWizard = { step: 'start_date' };
  ctx.reply('📅 Начальная дата (ДД.ММ.ГГГГ):', getCancelButton());
});

bot.command('additem', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.addItemWizard = { step: 'name' };
  ctx.reply('➕ Название:', getCancelButton());
});

bot.command('adddept', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.addDeptWizard = { step: 'name' };
  ctx.reply('➕ Название:', getCancelButton());
});

bot.command('additems', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.bulkItemsWizard = true;
  ctx.reply(`📋 <b>Массовое добавление товаров</b>\n\nФормат (каждый товар с новой строки):\n<code>Название, количество</code>\n\nПример:\n<code>Тонер картридж TK-1200, 150\nТонер картридж TK-1170, 100\nТонер картридж TK-3200, 5</code>`, { parse_mode: 'HTML', ...getCancelButton() });
});

bot.command('adddepts', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.bulkDeptsWizard = true;
  ctx.reply(`📋 <b>Массовое добавление подразделений</b>\n\nФормат (каждое подразделение с новой строки):\n<code>Название подразделения</code>\n\nПример:\n<code>Буровая бригада №1\nБуровая бригада №2\nЦех №1</code>`, { parse_mode: 'HTML', ...getCancelButton() });
});

bot.command('export', async (ctx) => {
  if (!isAdmin(ctx)) return;
  const transactions = await transactionsModel.getAllTransactions(helpers.getStartOfMonth(1), helpers.getEndOfDay(0));
  if (transactions.length === 0) { ctx.reply('📭 Нет данных.'); return; }
  const buffer = Buffer.from(helpers.toCSV(transactions), 'utf-8');
  await ctx.replyWithDocument({ source: buffer, filename: `export_${new Date().toISOString().split('T')[0]}.csv` }, { caption: `📥 ${transactions.length} записей` });
});

bot.command('pin', async (ctx) => {
  if (!isOwner(ctx)) return;
  const items = await nomenclatureModel.getAllItems();
  if (items.length === 0) { ctx.reply('📭 Пусто.'); return; }
  ctx.session.pinWizard = { action: 'pin' };
  await ctx.reply(`📌 Выберите товар:`, { parse_mode: 'HTML', ...getPinButtons(items) });
});

bot.command('unpin', async (ctx) => {
  if (!isOwner(ctx)) return;
  const items = await nomenclatureModel.getPopularItems();
  if (items.length === 0) { ctx.reply('📭 Нет закреплённых.'); return; }
  ctx.session.pinWizard = { action: 'unpin' };
  await ctx.reply(`📌 Выберите:`, { parse_mode: 'HTML', ...getPinButtons(items) });
});

bot.command('receive', async (ctx) => {
  if (!isAdmin(ctx)) return;
  const items = await nomenclatureModel.getAllItems();
  if (items.length === 0) { ctx.reply('📭 Пусто.'); return; }
  ctx.session.receiptWizard = { step: 'select_item', itemPage: 0 };
  await ctx.reply(`📥 <b>Поступление</b>\n\nВыберите:`, { parse_mode: 'HTML', ...getReceiptItemButtons(items, 0) });
});

bot.command('deleteitem', async (ctx) => {
  if (!isOwner(ctx)) return;
  const items = await nomenclatureModel.getAllItems();
  if (items.length === 0) { ctx.reply('📭 Нет товаров.'); return; }
  ctx.session.deleteWizard = { step: 'select', type: 'item' };
  const buttons = items.map(i => [Markup.button.callback(`${i.is_popular ? '📌 ' : ''}${i.name} (${i.quantity} ${i.unit})`, `delete_item_${i.id}`)]);
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
  await ctx.reply('🗑 <b>Удаление товара</b>\n\nВыберите товар:', { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) });
});

bot.command('deletedept', async (ctx) => {
  if (!isOwner(ctx)) return;
  const depts = await departmentsModel.getAllDepartments();
  if (depts.length === 0) { ctx.reply('📭 Нет подразделений.'); return; }
  ctx.session.deleteWizard = { step: 'select', type: 'dept', page: 0 };
  const buttons = getDeleteDeptButtons(depts, 0);
  await ctx.reply(
    buildDeleteDeptMessage(depts, 0),
    { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) }
  );
});

bot.command('admins', (ctx) => {
  if (!isOwner(ctx)) return;
  const adminList = config.ADMIN_IDS.length > 0 
    ? config.ADMIN_IDS.map(id => `• ${id}`).join('\n')
    : 'Нет администраторов';
  ctx.reply(
    `👥 <b>Администраторы</b>\n\n` +
    `👑 Владелец: ${config.OWNER_ID}\n\n` +
    `🔑 Администраторы:\n${adminList}\n\n` +
    `Для добавления/удаления администраторов отредактируйте переменную ADMIN_IDS в Railway.`,
    { parse_mode: 'HTML' }
  );
});

// ==========================================
// CALLBACK: ВЫБОР ТОВАРА
// ==========================================

bot.action(/pick_item_(\d+)/, async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz || wiz.step !== 'select_item') return ctx.answerCbQuery();
  const item = await nomenclatureModel.getItemById(parseInt(ctx.match[1]));
  if (!item) { ctx.answerCbQuery('❌ Не найден'); return; }
  if (item.quantity <= 0) { ctx.answerCbQuery('⚠️ Закончился!'); return; }
  
  // Проверяем, выбран ли уже этот товар
  const alreadySelected = wiz.selectedItems.some(si => si.item.id === item.id);
  if (alreadySelected) {
    ctx.answerCbQuery('⚠️ Уже выбран!');
    return;
  }
  
  wiz.selectedItem = item;
  wiz.step = 'select_quantity';
  ctx.answerCbQuery(`✅ ${item.name}`);
  ctx.editMessageText(buildQuantityMessage(item), { parse_mode: 'HTML', ...getQuantityButtons() });
});

bot.action(/items_page_(\d+)/, async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  wiz.itemPage = parseInt(ctx.match[1]);
  ctx.answerCbQuery();
  const items = await nomenclatureModel.getItemsForWizard();
  ctx.editMessageText(
    buildItemSelectionMessage(items, wiz.itemPage, wiz.selectedItems || []),
    { parse_mode: 'HTML', ...getItemButtons(items, wiz.itemPage, wiz.selectedItems || []) }
  );
});

bot.action('search_item', (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  wiz.step = 'typing_item_search';
  ctx.answerCbQuery('Введите');
  ctx.editMessageText('🔍 <b>Поиск</b>\n\nВведите:', { parse_mode: 'HTML' });
});

bot.action('back_to_items', async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  wiz.step = 'select_item';
  ctx.answerCbQuery();
  const items = await nomenclatureModel.getItemsForWizard();
  ctx.editMessageText(
    buildItemSelectionMessage(items, 0, wiz.selectedItems || []),
    { parse_mode: 'HTML', ...getItemButtons(items, 0, wiz.selectedItems || []) }
  );
});

// Переход к выбору подразделения после выбора товаров
bot.action('goto_department', async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz || wiz.selectedItems.length === 0) return ctx.answerCbQuery();
  
  wiz.step = 'select_department';
  wiz.deptPage = 0;
  ctx.answerCbQuery();
  
  const depts = await departmentsModel.getAllDepartments();
  ctx.editMessageText(
    buildDeptSelectionMessage(wiz.selectedItems, depts, 0),
    { parse_mode: 'HTML', ...getDeptButtons(depts, 0) }
  );
});

// ==========================================
// CALLBACK: КОЛИЧЕСТВО
// ==========================================

bot.action(/qty_(\d+)/, async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz || wiz.step !== 'select_quantity') return ctx.answerCbQuery();
  const qty = parseInt(ctx.match[1]);
  if (qty > wiz.selectedItem.quantity) { ctx.answerCbQuery(`⚠️ Макс: ${wiz.selectedItem.quantity}`); return; }
  
  // Добавляем товар в список выбранных
  wiz.selectedItems.push({
    item: wiz.selectedItem,
    quantity: qty
  });
  
  ctx.answerCbQuery(`✅ Добавлено: ${qty} ${wiz.selectedItem.unit}`);
  
  // Возвращаемся к выбору товаров
  wiz.step = 'select_item';
  const items = await nomenclatureModel.getItemsForWizard();
  ctx.editMessageText(
    buildItemSelectionMessage(items, 0, wiz.selectedItems),
    { parse_mode: 'HTML', ...getItemButtons(items, 0, wiz.selectedItems) }
  );
});

bot.action('qty_custom', (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz || wiz.step !== 'select_quantity') return ctx.answerCbQuery();
  wiz.step = 'typing_quantity';
  ctx.answerCbQuery('Введите');
  ctx.editMessageText(`✏️ <b>Количество</b>\n\nМакс: ${wiz.selectedItem.quantity} ${escapeHtml(wiz.selectedItem.unit)}\n\nВведите:`, { parse_mode: 'HTML' });
});

// ==========================================
// CALLBACK: ПОДРАЗДЕЛЕНИЕ
// ==========================================

bot.action(/pick_dept_(\d+)/, async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz || wiz.step !== 'select_department') return ctx.answerCbQuery();
  const dept = await departmentsModel.getDepartmentById(parseInt(ctx.match[1]));
  if (!dept) { ctx.answerCbQuery('❌ Не найдено'); return; }
  wiz.selectedDepartment = dept;
  wiz.step = 'confirm';
  ctx.answerCbQuery(`✅ ${dept.name}`);
  
  const now = helpers.getCurrentDateTime();
  const userName = `${ctx.from.first_name}${ctx.from.last_name ? ' ' + ctx.from.last_name : ''}`;
  
  let message = `✅ <b>Подтвердите передачу</b>\n\n━━━━━━━━━━━━━━━━━━\n`;
  message += `<b>Товары (${wiz.selectedItems.length}):</b>\n`;
  wiz.selectedItems.forEach((si, idx) => {
    message += `${idx + 1}. ${escapeHtml(si.item.name)} — ${si.quantity} ${escapeHtml(si.item.unit)}\n`;
  });
  message += `\n🏢 <b>${escapeHtml(dept.name)}</b>\n`;
  message += `👤 ${escapeHtml(userName)}\n`;
  message += `🕐 ${now}\n`;
  if (wiz.comment) {
    message += `💬 ${escapeHtml(wiz.comment)}\n`;
  }
  message += `━━━━━━━━━━━━━━━━━━`;
  
  ctx.editMessageText(message, { parse_mode: 'HTML', ...getConfirmButtons() });
});

bot.action(/depts_page_(\d+)/, async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  wiz.deptPage = parseInt(ctx.match[1]);
  ctx.answerCbQuery();
  const depts = await departmentsModel.getAllDepartments();
  ctx.editMessageText(
    buildDeptSelectionMessage(wiz.selectedItems, depts, wiz.deptPage),
    { parse_mode: 'HTML', ...getDeptButtons(depts, wiz.deptPage) }
  );
});

bot.action('search_dept', (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  wiz.step = 'typing_dept_search';
  ctx.answerCbQuery('Введите');
  ctx.editMessageText('🔍 <b>Поиск</b>\n\nВведите:', { parse_mode: 'HTML' });
});

bot.action('back_to_depts', async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  wiz.step = 'select_department';
  wiz.deptPage = 0;
  ctx.answerCbQuery();
  const depts = await departmentsModel.getAllDepartments();
  ctx.editMessageText(
    buildDeptSelectionMessage(wiz.selectedItems, depts, 0),
    { parse_mode: 'HTML', ...getDeptButtons(depts, 0) }
  );
});

// Добавить ещё товары
bot.action('add_more_items', async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  wiz.step = 'select_item';
  wiz.itemPage = 0;
  ctx.answerCbQuery();
  const items = await nomenclatureModel.getItemsForWizard();
  ctx.editMessageText(
    buildItemSelectionMessage(items, 0, wiz.selectedItems),
    { parse_mode: 'HTML', ...getItemButtons(items, 0, wiz.selectedItems) }
  );
});

// Добавить комментарий
bot.action('add_comment', (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  wiz.step = 'input_comment';
  ctx.answerCbQuery();
  ctx.editMessageText(
    `💬 <b>Введите комментарий</b>\n\n` +
    `Или отправьте "-" чтобы пропустить:`,
    { parse_mode: 'HTML' }
  );
});

// ==========================================
// CALLBACK: ПОДТВЕРЖДЕНИЕ
// ==========================================

bot.action('confirm_transfer', async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz || wiz.step !== 'confirm') return ctx.answerCbQuery();
  const now = helpers.getCurrentDateTime();
  const userName = `${ctx.from.first_name}${ctx.from.last_name ? ' ' + ctx.from.last_name : ''}`;
  const userUsername = ctx.from.username ? `@${ctx.from.username}` : '';
  
  // Создаём транзакции для каждого товара
  const transactionIds = [];
  for (const si of wiz.selectedItems) {
    const transactionId = await transactionsModel.createTransaction({
      itemId: si.item.id, itemName: si.item.name, quantity: si.quantity,
      departmentId: wiz.selectedDepartment.id, departmentName: wiz.selectedDepartment.name,
      issuedById: ctx.from.id, issuedByName: userName, issuedByUsername: userUsername,
    });
    transactionIds.push(transactionId);
    await nomenclatureModel.updateItemQuantity(si.item.id, -si.quantity);
  }
  
  // Формируем сообщение для мониторинга
  let msg = `📦 <b>РАСХОД</b>\n━━━━━━━━━━━━━━━━━━\n`;
  msg += `<b>Товары (${wiz.selectedItems.length}):</b>\n`;
  wiz.selectedItems.forEach((si, idx) => {
    msg += `${idx + 1}. ${escapeHtml(si.item.name)} — ${si.quantity} ${escapeHtml(si.item.unit)}\n`;
  });
  msg += `\n🏢 <b>${escapeHtml(wiz.selectedDepartment.name)}</b>\n`;
  msg += `👤 ${escapeHtml(userName)}\n`;
  msg += `🕐 ${now}\n`;
  if (wiz.comment) {
    msg += `💬 ${escapeHtml(wiz.comment)}\n`;
  }
  msg += `━━━━━━━━━━━━━━━━━━\n`;
  msg += `№ ${transactionIds.join(', ')}`;
  
  if (config.MONITORING_CHAT_ID) {
    try { await bot.telegram.sendMessage(config.MONITORING_CHAT_ID, msg, { parse_mode: 'HTML' }); } catch (e) { console.error('Ошибка мониторинга:', e.message); }
  }
  
  ctx.answerCbQuery('✅ Передано!');
  
  let confirmMsg = `✅ <b>Оформлено!</b>\n\n━━━━━━━━━━━━━━━━━━\n`;
  confirmMsg += `<b>Товары:</b>\n`;
  wiz.selectedItems.forEach((si, idx) => {
    confirmMsg += `${idx + 1}. ${escapeHtml(si.item.name)} — ${si.quantity} ${escapeHtml(si.item.unit)}\n`;
  });
  confirmMsg += `\n🏢 ${escapeHtml(wiz.selectedDepartment.name)}\n`;
  confirmMsg += `🕐 ${now}\n`;
  if (wiz.comment) {
    confirmMsg += `💬 ${escapeHtml(wiz.comment)}\n`;
  }
  confirmMsg += `━━━━━━━━━━━━━━━━━━\n`;
  confirmMsg += `№ ${transactionIds.join(', ')}`;
  
  try { ctx.editMessageText(confirmMsg, { parse_mode: 'HTML' }); } catch (e) {}
  resetWizard(ctx);
  ctx.reply('Что дальше?', getMenu(ctx));
});

// ==========================================
// CALLBACK: ЗАКРЕПЛЕНИЕ
// ==========================================

bot.action(/pin_item_(\d+)/, async (ctx) => {
  const pinWiz = ctx.session.pinWizard;
  if (!pinWiz) return ctx.answerCbQuery();
  const itemId = parseInt(ctx.match[1]);
  const item = await nomenclatureModel.getItemById(itemId);
  if (!item) { ctx.answerCbQuery('❌'); return; }
  const newValue = await nomenclatureModel.togglePopular(itemId);
  const action = newValue ? 'закреплён 📌' : 'снят 📌';
  ctx.answerCbQuery(`✅ ${action}`);
  ctx.editMessageText(`✅ <b>${escapeHtml(item.name)}</b> — ${action}`, { parse_mode: 'HTML' });
  ctx.session.pinWizard = null;
  ctx.reply('Готово!', getMenu(ctx));
});

// ==========================================
// CALLBACK: ПОСТУПЛЕНИЕ
// ==========================================

bot.action(/receipt_item_(\d+)/, async (ctx) => {
  const rw = ctx.session.receiptWizard;
  if (!rw || rw.step !== 'select_item') return ctx.answerCbQuery();
  const item = await nomenclatureModel.getItemById(parseInt(ctx.match[1]));
  if (!item) { ctx.answerCbQuery('❌'); return; }
  rw.selectedItem = item;
  rw.step = 'input_quantity';
  ctx.answerCbQuery(`✅ ${item.name}`);
  ctx.editMessageText(`📥 <b>Поступление</b>\n\n${escapeHtml(item.name)}\nОстаток: ${item.quantity} ${escapeHtml(item.unit)}\n\nВведите количество:`, { parse_mode: 'HTML' });
});

bot.action(/receipt_items_page_(\d+)/, async (ctx) => {
  const rw = ctx.session.receiptWizard;
  if (!rw) return ctx.answerCbQuery();
  rw.itemPage = parseInt(ctx.match[1]);
  ctx.answerCbQuery();
  const items = await nomenclatureModel.getAllItems();
  ctx.editMessageText(`📥 <b>Поступление</b>\n\nВыберите:`, { parse_mode: 'HTML', ...getReceiptItemButtons(items, rw.itemPage) });
});

bot.action('receipt_search_item', (ctx) => {
  const rw = ctx.session.receiptWizard;
  if (!rw) return ctx.answerCbQuery();
  rw.step = 'typing_search';
  ctx.answerCbQuery('Введите');
  ctx.editMessageText('🔍 <b>Поиск</b>\n\nВведите:', { parse_mode: 'HTML' });
});

// ==========================================
// CALLBACK: УДАЛЕНИЕ
// ==========================================

// Удаление товара: выбор
bot.action(/^delete_item_(\d+)$/, async (ctx) => {
  if (!ctx.session.deleteWizard) {
    ctx.session.deleteWizard = { step: 'select', type: 'item' };
  }
  
  const dw = ctx.session.deleteWizard;
  const itemId = parseInt(ctx.match[1]);
  const item = await nomenclatureModel.getItemById(itemId);
  if (!item) { ctx.answerCbQuery('❌ Не найден'); return; }
  
  dw.selectedItem = item;
  dw.step = 'confirm';
  ctx.answerCbQuery();
  
  const buttons = [
    [Markup.button.callback('✅ Да, удалить', `confirm_delete_${itemId}`)],
    [Markup.button.callback('❌ Нет, отмена', 'cancel_delete')]
  ];
  
  ctx.editMessageText(
    `⚠️ <b>Подтвердите удаление</b>\n\n` +
    `📦 ${escapeHtml(item.name)}\n` +
    `📊 Остаток: ${item.quantity} ${escapeHtml(item.unit)}\n` +
    `${item.is_popular ? '📌 Закреплён\n' : ''}` +
    `\nУдалить этот товар?`,
    { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) }
  );
});

// Удаление товара: подтверждение
bot.action(/^confirm_delete_(\d+)$/, async (ctx) => {
  const dw = ctx.session.deleteWizard;
  if (!dw) return ctx.answerCbQuery();
  
  const itemId = parseInt(ctx.match[1]);
  const item = dw.selectedItem;
  
  if (!item) {
    ctx.answerCbQuery('❌ Товар не выбран');
    return;
  }
  
  try {
    await nomenclatureModel.deleteItem(itemId);
    ctx.answerCbQuery('✅ Удалено');
    ctx.editMessageText(
      `✅ <b>Товар удалён</b>\n\n📦 ${escapeHtml(item.name)}`,
      { parse_mode: 'HTML' }
    );
    ctx.session.deleteWizard = null;
    ctx.reply('Готово!', getMenu(ctx));
  } catch (err) {
    ctx.answerCbQuery('❌ Ошибка');
    ctx.reply(
      `⚠️ <b>Невозможно удалить</b>\n\n` +
      `📦 ${escapeHtml(item.name)}\n\n` +
      `${err.message}\n\n` +
      `Сначала удалите связанные транзакции или используйте команду /export для экспорта истории.`,
      { parse_mode: 'HTML' }
    );
  }
});

// Удаление: отмена
bot.action('cancel_delete', (ctx) => {
  ctx.session.deleteWizard = null;
  ctx.answerCbQuery();
  ctx.editMessageText('❌ Удаление отменено');
  ctx.reply('Выберите действие:', getMenu(ctx));
});

// Удаление подразделения: выбор
bot.action(/^delete_dept_(\d+)$/, async (ctx) => {
  if (!ctx.session.deleteWizard) {
    ctx.session.deleteWizard = { step: 'select', type: 'dept', page: 0 };
  }
  
  const dw = ctx.session.deleteWizard;
  const deptId = parseInt(ctx.match[1]);
  const dept = await departmentsModel.getDepartmentById(deptId);
  if (!dept) { ctx.answerCbQuery('❌ Не найдено'); return; }
  
  dw.selectedDept = dept;
  dw.step = 'confirm';
  ctx.answerCbQuery();
  
  const buttons = [
    [Markup.button.callback('✅ Да, удалить', `confirm_delete_dept_${deptId}`)],
    [Markup.button.callback('❌ Нет, отмена', 'cancel_delete')]
  ];
  
  ctx.editMessageText(
    `⚠️ <b>Подтвердите удаление</b>\n\n` +
    `🏢 ${escapeHtml(dept.name)}\n\n` +
    `Удалить это подразделение?`,
    { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) }
  );
});

// Навигация по страницам подразделений при удалении
bot.action(/^delete_depts_page_(\d+)$/, async (ctx) => {
  const dw = ctx.session.deleteWizard;
  if (!dw) return ctx.answerCbQuery();
  
  const page = parseInt(ctx.match[1]);
  dw.page = page;
  ctx.answerCbQuery();
  
  const depts = await departmentsModel.getAllDepartments();
  const buttons = getDeleteDeptButtons(depts, page);
  
  ctx.editMessageText(
    buildDeleteDeptMessage(depts, page),
    { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) }
  );
});

// Удаление подразделения: подтверждение
bot.action(/^confirm_delete_dept_(\d+)$/, async (ctx) => {
  const dw = ctx.session.deleteWizard;
  if (!dw) return ctx.answerCbQuery();
  
  const deptId = parseInt(ctx.match[1]);
  const dept = dw.selectedDept;
  
  if (!dept) {
    ctx.answerCbQuery('❌ Подразделение не выбрано');
    return;
  }
  
  try {
    await departmentsModel.deleteDepartment(deptId);
    ctx.answerCbQuery('✅ Удалено');
    ctx.editMessageText(
      `✅ <b>Подразделение удалено</b>\n\n🏢 ${escapeHtml(dept.name)}`,
      { parse_mode: 'HTML' }
    );
    ctx.session.deleteWizard = null;
    ctx.reply('Готово!', getMenu(ctx));
  } catch (err) {
    ctx.answerCbQuery('❌ Ошибка');
    ctx.reply(
      `⚠️ <b>Невозможно удалить</b>\n\n` +
      `🏢 ${escapeHtml(dept.name)}\n\n` +
      `${err.message}\n\n` +
      `Сначала удалите связанные транзакции или используйте команду /export для экспорта истории.`,
      { parse_mode: 'HTML' }
    );
  }
});

bot.action('cancel_wizard', (ctx) => {
  resetWizard(ctx);
  ctx.answerCbQuery();
  try { ctx.editMessageText('❌ Отменено.'); } catch (e) {}
  ctx.reply('Выберите:', getMenu(ctx));
});

bot.action('show_all_items', async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  wiz.step = 'select_item'; wiz.itemPage = 0;
  ctx.answerCbQuery();
  const items = await nomenclatureModel.getItemsForWizard();
  ctx.editMessageText(
    buildItemSelectionMessage(items, 0, wiz.selectedItems || []),
    { parse_mode: 'HTML', ...getItemButtons(items, 0, wiz.selectedItems || []) }
  );
});

bot.action('show_all_depts', async (ctx) => {
  const wiz = ctx.session.wizard;
  if (!wiz) return ctx.answerCbQuery();
  wiz.step = 'select_department'; wiz.deptPage = 0;
  ctx.answerCbQuery();
  const depts = await departmentsModel.getAllDepartments();
  ctx.editMessageText(
    buildDeptSelectionMessage(wiz.selectedItems || [], depts, 0),
    { parse_mode: 'HTML', ...getDeptButtons(depts, 0) }
  );
});

bot.action('show_all_receipt_items', async (ctx) => {
  const rw = ctx.session.receiptWizard;
  if (!rw) return ctx.answerCbQuery();
  rw.step = 'select_item'; rw.itemPage = 0;
  ctx.answerCbQuery();
  const items = await nomenclatureModel.getAllItems();
  ctx.editMessageText(`📥 <b>Поступление</b>\n\nВыберите:`, { parse_mode: 'HTML', ...getReceiptItemButtons(items, 0) });
});

// ==========================================
// ТЕКСТОВЫЕ ОБРАБОТЧИКИ
// ==========================================

bot.on('text', async (ctx) => {
  if (!ctx.session) ctx.session = {};
  const text = ctx.message.text;

  // Поиск товара (wizard)
  if (ctx.session.wizard?.step === 'typing_item_search' || ctx.session.wizard?.step === 'select_item') {
    const results = await nomenclatureModel.searchNomenclature(text, 8);
    if (results.length === 0) { ctx.reply(`😔 Не найдено.`); return; }
    ctx.session.wizard.step = 'select_item';
    const wiz = ctx.session.wizard;
    const buttons = results.map(i => {
      const isSelected = wiz.selectedItems && wiz.selectedItems.some(si => si.item.id === i.id);
      const mark = isSelected ? '✅ ' : '';
      return [Markup.button.callback(`${mark}${i.is_popular ? '📌 ' : ''}${i.name} (${i.quantity})`, `pick_item_${i.id}`)];
    });
    
    const navButtons = [[Markup.button.callback('📋 Все', 'show_all_items')]];
    if (wiz.selectedItems && wiz.selectedItems.length > 0) {
      navButtons.push([Markup.button.callback(`➡️ Перейти к подразделению (${wiz.selectedItems.length})`, 'goto_department')]);
    }
    navButtons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
    
    ctx.reply(`🔍 Найдено: ${results.length}`, { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons.concat(navButtons)) });
    return;
  }

  // Ввод количества
  if (ctx.session.wizard?.step === 'typing_quantity') {
    const qty = parseFloat(text.replace(',', '.'));
    const wiz = ctx.session.wizard;
    if (isNaN(qty) || qty <= 0) { ctx.reply('⚠️ Число > 0'); return; }
    if (qty > wiz.selectedItem.quantity) { ctx.reply(`⚠️ Макс: ${wiz.selectedItem.quantity}`); return; }
    
    // Добавляем товар в список выбранных
    if (!wiz.selectedItems) wiz.selectedItems = [];
    wiz.selectedItems.push({
      item: wiz.selectedItem,
      quantity: qty
    });
    
    // Возвращаемся к выбору товаров
    wiz.step = 'select_item';
    const items = await nomenclatureModel.getItemsForWizard();
    ctx.reply(
      `✅ Добавлено: ${qty} ${wiz.selectedItem.unit}`,
      { parse_mode: 'HTML' }
    );
    ctx.reply(
      buildItemSelectionMessage(items, 0, wiz.selectedItems),
      { parse_mode: 'HTML', ...getItemButtons(items, 0, wiz.selectedItems) }
    );
    return;
  }

  // Ввод комментария
  if (ctx.session.wizard?.step === 'input_comment') {
    const wiz = ctx.session.wizard;
    if (text === '-') {
      wiz.comment = '';
    } else {
      wiz.comment = text;
    }
    wiz.step = 'confirm';
    
    const now = helpers.getCurrentDateTime();
    const userName = `${ctx.from.first_name}${ctx.from.last_name ? ' ' + ctx.from.last_name : ''}`;
    
    let message = `✅ <b>Подтвердите передачу</b>\n\n━━━━━━━━━━━━━━━━━━\n`;
    message += `<b>Товары (${wiz.selectedItems.length}):</b>\n`;
    wiz.selectedItems.forEach((si, idx) => {
      message += `${idx + 1}. ${escapeHtml(si.item.name)} — ${si.quantity} ${escapeHtml(si.item.unit)}\n`;
    });
    message += `\n🏢 <b>${escapeHtml(wiz.selectedDepartment.name)}</b>\n`;
    message += `👤 ${escapeHtml(userName)}\n`;
    message += `🕐 ${now}\n`;
    if (wiz.comment) {
      message += `💬 ${escapeHtml(wiz.comment)}\n`;
    }
    message += `━━━━━━━━━━━━━━━━━━`;
    
    ctx.reply(message, { parse_mode: 'HTML', ...getConfirmButtons() });
    return;
  }

  // Поиск подразделения
  if (ctx.session.wizard?.step === 'typing_dept_search' || ctx.session.wizard?.step === 'select_department') {
    const results = await departmentsModel.searchDepartments(text, 8);
    if (results.length === 0) { ctx.reply(`😔 Не найдено.`); return; }
    ctx.session.wizard.step = 'select_department';
    const buttons = results.map(d => [Markup.button.callback(d.name, `pick_dept_${d.id}`)]);
    buttons.push([Markup.button.callback('📋 Все', 'show_all_depts')], [Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
    ctx.reply(`🔍 Найдено: ${results.length}`, { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) });
    return;
  }

  // Поступление: ввод количества
  if (ctx.session.receiptWizard?.step === 'input_quantity') {
    const qty = parseFloat(text.replace(',', '.'));
    if (isNaN(qty) || qty <= 0) { ctx.reply('⚠️ Число > 0'); return; }
    const rw = ctx.session.receiptWizard;
    const userName = `${ctx.from.first_name}${ctx.from.last_name ? ' ' + ctx.from.last_name : ''}`;
    const userUsername = ctx.from.username ? `@${ctx.from.username}` : '';
    await nomenclatureModel.updateItemQuantity(rw.selectedItem.id, qty);
    const receiptId = await receiptsModel.createReceipt({ itemId: rw.selectedItem.id, itemName: rw.selectedItem.name, quantity: qty, receivedById: ctx.from.id, receivedByName: userName, receivedByUsername: userUsername });
    const now = helpers.getCurrentDateTime();
    const msg = `📥 <b>ПРИХОД</b>\n━━━━━━━━━━━━━━━━━━\n📋 <b>${escapeHtml(rw.selectedItem.name)}</b>\n📊 <b>+${qty} ${escapeHtml(rw.selectedItem.unit)}</b>\n👤 ${escapeHtml(userName)}\n🕐 ${now}\n━━━━━━━━━━━━━━━━━━\n№ ${receiptId}`;
    if (config.MONITORING_CHAT_ID) { try { await bot.telegram.sendMessage(config.MONITORING_CHAT_ID, msg, { parse_mode: 'HTML' }); } catch (e) { console.error('Ошибка:', e.message); } }
    ctx.reply(`✅ <b>Поступление!</b>\n\n📋 ${escapeHtml(rw.selectedItem.name)}\n📊 +${qty} ${escapeHtml(rw.selectedItem.unit)}\n📦 Остаток: ${rw.selectedItem.quantity + qty}\n🕐 ${now}\n№ ${receiptId}`, { parse_mode: 'HTML' });
    ctx.session.receiptWizard = null;
    ctx.reply('Что дальше?', getMenu(ctx));
    return;
  }

  // Поступление: поиск
  if (ctx.session.receiptWizard?.step === 'typing_search' || ctx.session.receiptWizard?.step === 'select_item') {
    const results = await nomenclatureModel.searchNomenclature(text, 8);
    if (results.length === 0) { ctx.reply(`😔 Не найдено.`); return; }
    ctx.session.receiptWizard.step = 'select_item';
    const buttons = results.map(i => [Markup.button.callback(i.name, `receipt_item_${i.id}`)]);
    buttons.push([Markup.button.callback('📋 Все', 'show_all_receipt_items')], [Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
    ctx.reply(`🔍 Найдено: ${results.length}`, { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) });
    return;
  }

  // Report wizard
  if (ctx.session.reportWizard) {
    const rw = ctx.session.reportWizard;
    if (rw.step === 'start_date') { const p = parseDate(text); if (!p) { ctx.reply('⚠️ ДД.ММ.ГГГГ'); return; } rw.startDate = p; rw.step = 'end_date'; ctx.reply('📅 Конечная дата:'); return; }
    if (rw.step === 'end_date') { const p = parseDate(text); if (!p) { ctx.reply('⚠️ ДД.ММ.ГГГГ'); return; } rw.endDate = p; ctx.session.reportWizard = null; await sendReport(ctx, rw.startDate, rw.endDate, '📋 Отчёт'); return; }
  }

  // Add item
  if (ctx.session.addItemWizard) {
    const wiz = ctx.session.addItemWizard;
    if (wiz.step === 'name') { wiz.name = text; wiz.step = 'quantity'; ctx.reply('📊 Количество (0 если нет):'); return; }
    if (wiz.step === 'quantity') {
      const qty = parseFloat(text.replace(',', '.'));
      if (isNaN(qty) || qty < 0) { ctx.reply('⚠️ Число'); return; }
      try { await nomenclatureModel.addItem(wiz.name, 'шт', qty); ctx.session.addItemWizard = null; ctx.reply(`✅ ${wiz.name} — ${qty} шт`, getMenu(ctx)); } catch (e) { ctx.reply(e.message.includes('UNIQUE') ? '⚠️ Уже есть!' : '❌ ' + e.message); }
      return;
    }
  }

  // Add department
  if (ctx.session.addDeptWizard) {
    try { await departmentsModel.addDepartment(text); ctx.session.addDeptWizard = null; ctx.reply(`✅ ${text}`, getMenu(ctx)); } catch (e) { ctx.reply(e.message.includes('UNIQUE') ? '⚠️ Уже есть!' : '❌ ' + e.message); }
    return;
  }

  // Bulk items
  if (ctx.session.bulkItemsWizard) {
    ctx.session.bulkItemsWizard = false;
    const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    let added = 0, skipped = 0;
    for (const line of lines) {
      try {
        let name = line, qty = 0;
        // Формат: "Название, количество"
        const parts = line.split(',');
        if (parts.length >= 2) {
          name = parts[0].trim();
          qty = parseFloat(parts[1].trim()) || 0;
        } else {
          name = line.trim();
          qty = 0;
        }
        if (name.length === 0) continue;
        await nomenclatureModel.addItem(name, 'шт', qty);
        added++;
      } catch (e) { if (e.message.includes('UNIQUE')) skipped++; }
    }
    ctx.reply(`✅ Добавлено: ${added}\n⚠️ Пропущено: ${skipped}`, getMenu(ctx));
    return;
  }

  // Bulk departments
  if (ctx.session.bulkDeptsWizard) {
    ctx.session.bulkDeptsWizard = false;
    const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    let added = 0, skipped = 0;
    for (const line of lines) {
      try { await departmentsModel.addDepartment(line); added++; } catch (e) { if (e.message.includes('UNIQUE')) skipped++; }
    }
    ctx.reply(`✅ Добавлено: ${added}\n⚠️ Пропущено: ${skipped}`, getMenu(ctx));
    return;
  }
});

// ==========================================
// ВСПОМОГАТЕЛЬНЫЕ
// ==========================================

function parseDate(str) {
  const m = str.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!m) return null;
  const d = new Date(m[3], m[2] - 1, m[1]);
  if (isNaN(d.getTime())) return null;
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

async function sendReport(ctx, startDate, endDate, title) {
  const transactions = await transactionsModel.getTransactionsByPeriod(startDate, endDate);
  if (transactions.length === 0) { ctx.reply(`${title}\n\n📭 Нет операций.`); return; }
  const summary = await transactionsModel.getExpenseSummary(startDate, endDate);
  const deptSummary = await transactionsModel.getDepartmentSummary(startDate, endDate);
  let msg = `${title}\n📅 ${helpers.formatDate(startDate)} — ${helpers.formatDate(endDate)}\n📊 Операций: ${transactions.length}\n\n📦 <b>Расход:</b>\n`;
  summary.forEach(s => { msg += `• ${escapeHtml(s.item_name)}: ${s.total_quantity} шт\n`; });
  msg += `\n🏢 <b>Подразделения:</b>\n`;
  deptSummary.forEach(s => { msg += `• ${escapeHtml(s.department_name)}: ${s.total_quantity} шт\n`; });
  msg += `\n📝 <b>Детализация:</b>\n`;
  transactions.forEach(t => { msg += `${helpers.formatDateTime(t.created_at)} | ${escapeHtml(t.item_name)} | ${t.quantity} шт → ${escapeHtml(t.department_name)}\n`; });
  if (msg.length > 4000) { ctx.reply(msg.substring(0, 4000), { parse_mode: 'HTML' }); ctx.reply(msg.substring(4000), { parse_mode: 'HTML' }); } else { ctx.reply(msg, { parse_mode: 'HTML' }); }
}

// ==========================================
// ЗАПУСК
// ==========================================

bot.catch((err, ctx) => {
  console.error('Bot error:', err);
  ctx.reply('⚠️ Ошибка. Попробуйте ещё раз.').catch(() => {});
});

// Функция запуска с retry
async function startBot(retries = 5, delay = 10000) {
  // Очищаем webhook перед запуском
  try {
    await bot.telegram.deleteWebhook({ drop_pending_updates: true });
    console.log('🧹 Webhook очищен');
  } catch (e) {
    console.log('⚠️ Не удалось очистить webhook:', e.message);
  }
  
  for (let i = 0; i < retries; i++) {
    try {
      await initDatabase();
      await bot.launch();
      console.log('✅ Бот запущен!');
      console.log(`👤 Владелец: ${config.OWNER_ID || 'не задан'}`);
      console.log(`📢 Канал: ${config.MONITORING_CHAT_ID || 'не задан'}`);
      console.log(`🗄 PostgreSQL: подключён`);
      return;
    } catch (err) {
      console.error(`❌ Попытка ${i + 1}/${retries} не удалась:`, err.message);
      if (i < retries - 1) {
        console.log(`⏳ Жду ${delay / 1000} сек перед повторной попыткой...`);
        await new Promise(resolve => setTimeout(resolve, delay));
      } else {
        console.error('❌ Все попытки исчерпаны. Завершаю работу.');
        process.exit(1);
      }
    }
  }
}

// Инициализация БД и запуск
startBot();

// Graceful shutdown
function gracefulShutdown(signal) {
  console.log(`Получен сигнал ${signal}. Завершаю работу...`);
  bot.stop(signal);
  setTimeout(() => {
    console.log('Бот остановлен.');
    process.exit(0);
  }, 1000);
}

process.once('SIGINT', () => gracefulShutdown('SIGINT'));
process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));

// Обработка необработанных ошибок
process.on('uncaughtException', (err) => {
  console.error('Необработанная ошибка:', err);
  gracefulShutdown('uncaughtException');
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('Необработанный rejection:', reason);
});
