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
// FSM СЦЕНЫ (пошаговый процесс передачи ТМЦ)
// ==========================================

function getUserState(ctx) {
  if (!ctx.session) ctx.session = {};
  if (!ctx.session.wizard) {
    ctx.session.wizard = { step: null };
  }
  return ctx.session.wizard;
}

function resetWizard(ctx) {
  if (!ctx.session) ctx.session = {};
  ctx.session.wizard = { step: null };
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

function getSearchResultsKeyboard(items, type) {
  const buttons = items.map(item => {
    if (type === 'item') {
      return [Markup.button.callback(`${item.name} (ост: ${item.quantity} ${item.unit})`, `select_item_${item.id}`)];
    } else {
      return [Markup.button.callback(item.name, `select_dept_${item.id}`)];
    }
  });
  buttons.push([Markup.button.callback('❌ Отмена', 'cancel_wizard')]);
  return Markup.inlineKeyboard(buttons);
}

function getQuantityConfirmKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('✅ Подтвердить', 'confirm_quantity')],
    [Markup.button.callback('❌ Отмена', 'cancel_wizard')],
  ]);
}

// ==========================================
// ПРОВЕРКА ПРАВ
// ==========================================

function isOwner(ctx) {
  return ctx.from.id === config.OWNER_ID;
}

// Экранируем HTML-символы в пользовательских данных
function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ==========================================
// КОМАНДЫ (ДОЛЖНЫ БЫТЬ ПЕРЕД bot.on('text'))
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
// КНОПКИ МЕНЮ (bot.hears - ДОЛЖНЫ БЫТЬ ПЕРЕД bot.on('text'))
// ==========================================

bot.hears('📦 Передать ТМЦ', (ctx) => {
  const state = getUserState(ctx);
  state.step = 'search_item';
  state.searchQuery = '';
  ctx.reply(
    '🔍 Введите название товара (или часть названия):\n\n' +
    'Я покажу подходящие позиции из номенклатуры.',
    getCancelButton()
  );
});

bot.hears('❌ Отмена', (ctx) => {
  resetWizard(ctx);
  if (ctx.session) {
    ctx.session.reportWizard = null;
    ctx.session.addItemWizard = null;
    ctx.session.addDeptWizard = null;
  }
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
  const start = helpers.getStartOfDay(0);
  const end = helpers.getEndOfDay(0);
  sendReport(ctx, start, end, '📋 Отчёт за сегодня');
});

bot.hears('📋 Отчёт за неделю', (ctx) => {
  if (!isOwner(ctx)) return;
  const start = helpers.getStartOfDay(7);
  const end = helpers.getEndOfDay(0);
  sendReport(ctx, start, end, '📋 Отчёт за неделю');
});

bot.hears('📋 Отчёт за месяц', (ctx) => {
  if (!isOwner(ctx)) return;
  const start = helpers.getStartOfMonth(0);
  const end = helpers.getEndOfDay(0);
  sendReport(ctx, start, end, '📋 Отчёт за текущий месяц');
});

bot.hears('📋 Отчёт произвольный', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.reportWizard = { step: 'start_date' };
  ctx.reply(
    '📅 Введите начальную дату в формате ДД.ММ.ГГГГ\n' +
    'Например: 01.01.2025\n\n' +
    '❌ Отмена — для отмены',
    getCancelButton()
  );
});

bot.hears('🗃 Остатки на складе', (ctx) => {
  if (!isOwner(ctx)) return;
  const items = nomenclatureModel.getAllItems();
  
  if (items.length === 0) {
    ctx.reply('📭 Номенклатура пуста. Добавьте товары через /additem');
    return;
  }

  let message = '🗃 <b>Остатки на складе:</b>\n\n';
  items.forEach(item => {
    const status = item.quantity <= 0 ? '🔴' : item.quantity <= 5 ? '🟡' : '🟢';
    message += `${status} ${escapeHtml(item.name)}: ${item.quantity} ${escapeHtml(item.unit)}\n`;
  });

  if (message.length > 4000) {
    ctx.reply(message.substring(0, 4000), { parse_mode: 'HTML' });
  } else {
    ctx.reply(message, { parse_mode: 'HTML' });
  }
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
    caption: `📥 Экспорт операций с ${helpers.formatDate(start)} по ${helpers.formatDate(end)}\nВсего записей: ${transactions.length}`
  });
});

bot.hears('⚙️ Добавить товар', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.addItemWizard = { step: 'name' };
  ctx.reply(
    '➕ Добавление товара в номенклатуру\n\n' +
    'Введите название товара:',
    getCancelButton()
  );
});

bot.hears('⚙️ Добавить подразделение', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.addDeptWizard = { step: 'name' };
  ctx.reply(
    '➕ Добавление подразделения\n\n' +
    'Введите название подразделения:',
    getCancelButton()
  );
});

// ==========================================
// SLASH КОМАНДЫ (ТОЖЕ ДОЛЖНЫ БЫТЬ ПЕРЕД bot.on('text'))
// ==========================================

bot.command('balance', (ctx) => {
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

bot.command('report', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.reportWizard = { step: 'start_date' };
  ctx.reply(
    '📅 Введите начальную дату (ДД.ММ.ГГГГ):\n' +
    'Например: 01.01.2025'
  );
});

bot.command('additem', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.addItemWizard = { step: 'name' };
  ctx.reply(
    '➕ Добавление товара в номенклатуру\n\n' +
    'Введите название товара:',
    getCancelButton()
  );
});

bot.command('adddept', (ctx) => {
  if (!isOwner(ctx)) return;
  ctx.session.addDeptWizard = { step: 'name' };
  ctx.reply(
    '➕ Добавление подразделения\n\n' +
    'Введите название подразделения:',
    getCancelButton()
  );
});

bot.command('export', async (ctx) => {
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
    caption: `📥 Экспорт операций с ${helpers.formatDate(start)} по ${helpers.formatDate(end)}\nВсего записей: ${transactions.length}`
  });
});

// ==========================================
// CALLBACK ОБРАБОТЧИКИ (inline кнопки)
// ==========================================

bot.action('cancel_wizard', (ctx) => {
  resetWizard(ctx);
  if (ctx.session) {
    ctx.session.reportWizard = null;
    ctx.session.addItemWizard = null;
    ctx.session.addDeptWizard = null;
  }
  ctx.answerCbQuery();
  const isOwnerUser = ctx.from.id === config.OWNER_ID;
  const keyboard = isOwnerUser ? getOwnerMenu() : getMainMenu();
  ctx.editMessageText('❌ Операция отменена.');
  ctx.reply('Выберите действие:', keyboard);
});

bot.action(/select_item_(\d+)/, (ctx) => {
  const state = getUserState(ctx);
  if (state.step !== 'select_item') return ctx.answerCbQuery();
  
  const itemId = parseInt(ctx.match[1]);
  const item = nomenclatureModel.getItemById(itemId);
  
  if (!item) {
    ctx.answerCbQuery('❌ Товар не найден');
    return;
  }

  if (item.quantity <= 0) {
    ctx.answerCbQuery('⚠️ Товар закончился!');
    ctx.reply(`⚠️ Товар "${item.name}" закончился на складе. Выберите другой или ❌ Отмена.`);
    return;
  }

  state.selectedItem = item;
  state.step = 'input_quantity';
  
  ctx.answerCbQuery(`✅ Выбран: ${item.name}`);
  ctx.editMessageText(
    `📦 Выбран товар: <b>${escapeHtml(item.name)}</b>\n` +
    `📊 Остаток на складе: ${item.quantity} ${escapeHtml(item.unit)}\n\n` +
    `Введите количество для передачи:`,
    { parse_mode: 'HTML' }
  );
});

bot.action(/select_dept_(\d+)/, (ctx) => {
  const state = getUserState(ctx);
  if (state.step !== 'select_department') return ctx.answerCbQuery();
  
  const deptId = parseInt(ctx.match[1]);
  const dept = departmentsModel.getDepartmentById(deptId);
  
  if (!dept) {
    ctx.answerCbQuery('❌ Подразделение не найдено');
    return;
  }

  state.selectedDepartment = dept;
  state.step = 'confirm';
  
  ctx.answerCbQuery(`✅ Подразделение: ${dept.name}`);
  
  const now = helpers.getCurrentDateTime();
  const userName = `${ctx.from.first_name}${ctx.from.last_name ? ' ' + ctx.from.last_name : ''}`;
  
  ctx.editMessageText(
    `✅ <b>Подтвердите передачу:</b>\n\n` +
    `📦 ТМЦ: <b>${escapeHtml(state.selectedItem.name)}</b>\n` +
    `📊 Кол-во: <b>${state.quantity} ${escapeHtml(state.selectedItem.unit)}</b>\n` +
    `🏢 Подразделение: <b>${escapeHtml(state.selectedDepartment.name)}</b>\n` +
    `👤 Выдал: ${escapeHtml(userName)}\n` +
    `🕐 Дата: ${now}`,
    { parse_mode: 'HTML', ...getQuantityConfirmKeyboard() }
  );
});

bot.action('confirm_quantity', async (ctx) => {
  const state = getUserState(ctx);
  if (state.step !== 'confirm') return ctx.answerCbQuery();
  
  const now = helpers.getCurrentDateTime();
  const userName = `${ctx.from.first_name}${ctx.from.last_name ? ' ' + ctx.from.last_name : ''}`;
  const userUsername = ctx.from.username ? `@${ctx.from.username}` : '';
  
  const transactionId = transactionsModel.createTransaction({
    itemId: state.selectedItem.id,
    itemName: state.selectedItem.name,
    quantity: state.quantity,
    departmentId: state.selectedDepartment.id,
    departmentName: state.selectedDepartment.name,
    issuedById: ctx.from.id,
    issuedByName: userName,
    issuedByUsername: userUsername,
  });

  nomenclatureModel.updateItemQuantity(state.selectedItem.id, -state.quantity);

  const monitoringMessage = 
    `📦 <b>ПЕРЕДАЧА ТМЦ</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `📋 ТМЦ: <b>${escapeHtml(state.selectedItem.name)}</b>\n` +
    `📊 Количество: <b>${state.quantity} ${escapeHtml(state.selectedItem.unit)}</b>\n` +
    `🏢 Подразделение: <b>${escapeHtml(state.selectedDepartment.name)}</b>\n` +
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
  ctx.editMessageText(
    `✅ <b>Передача оформлена!</b>\n\n` +
    `📋 ТМЦ: ${escapeHtml(state.selectedItem.name)}\n` +
    `📊 Кол-во: ${state.quantity} ${escapeHtml(state.selectedItem.unit)}\n` +
    `🏢 Подразделение: ${escapeHtml(state.selectedDepartment.name)}\n` +
    `🕐 ${now}\n\n` +
    `№ операции: ${transactionId}`,
    { parse_mode: 'HTML' }
  );

  resetWizard(ctx);
  const isOwnerUser = ctx.from.id === config.OWNER_ID;
  const keyboard = isOwnerUser ? getOwnerMenu() : getMainMenu();
  ctx.reply('Что дальше?', keyboard);
});

// ==========================================
// ТЕКСТОВЫЕ ОБРАБОТЧИКИ (bot.on('text') - В САМОМ КОНЦЕ!)
// ==========================================

bot.on('text', async (ctx) => {
  if (!ctx.session) ctx.session = {};
  const text = ctx.message.text;
  
  // === FSM Wizard (передача ТМЦ) ===
  const state = getUserState(ctx);
  
  if (state.step === 'search_item') {
    const results = nomenclatureModel.searchNomenclature(text, config.SEARCH_RESULTS_LIMIT);
    
    if (results.length === 0) {
      ctx.reply(
        '😔 Ничего не найдено по запросу "' + text + '"\n\n' +
        'Попробуйте ввести другое название или нажмите ❌ Отмена',
      );
      return;
    }

    state.step = 'select_item';
    ctx.reply(
      `📋 Найдено ${results.length} позиций. Выберите товар:`,
      getSearchResultsKeyboard(results, 'item')
    );
    return;
  }

  if (state.step === 'input_quantity') {
    const qty = parseFloat(text.replace(',', '.'));
    
    if (isNaN(qty) || qty <= 0) {
      ctx.reply('⚠️ Введите корректное число (больше 0). Например: 5 или 2.5');
      return;
    }

    if (qty > state.selectedItem.quantity) {
      ctx.reply(
        `⚠️ На складе осталось только ${state.selectedItem.quantity} ${state.selectedItem.unit}.\n` +
        `Введите количество не больше ${state.selectedItem.quantity}, или ❌ Отмена.`
      );
      return;
    }

    state.quantity = qty;
    state.step = 'search_department';
    
    ctx.reply(
      `✅ Количество: ${qty} ${state.selectedItem.unit}\n\n` +
      `🔍 Теперь введите название подразделения-получателя:`,
      getCancelButton()
    );
    return;
  }

  if (state.step === 'search_department') {
    const results = departmentsModel.searchDepartments(text, config.SEARCH_RESULTS_LIMIT);
    
    if (results.length === 0) {
      ctx.reply(
        '😔 Подразделение не найдено.\n\n' +
        'Попробуйте другое название или нажмите ❌ Отмена',
      );
      return;
    }

    state.step = 'select_department';
    ctx.reply(
      `📋 Найдено ${results.length} подразделений. Выберите получателя:`,
      getSearchResultsKeyboard(results, 'department')
    );
    return;
  }

  // === Report Wizard ===
  if (ctx.session.reportWizard) {
    const rw = ctx.session.reportWizard;
    
    if (rw.step === 'start_date') {
      const parsed = parseDate(text);
      if (!parsed) {
        ctx.reply('⚠️ Неверный формат даты. Используйте ДД.ММ.ГГГГ');
        return;
      }
      rw.startDate = parsed;
      rw.step = 'end_date';
      ctx.reply('📅 Теперь введите конечную дату (ДД.ММ.ГГГГ):');
      return;
    }
    
    if (rw.step === 'end_date') {
      const parsed = parseDate(text);
      if (!parsed) {
        ctx.reply('⚠️ Неверный формат даты. Используйте ДД.ММ.ГГГГ');
        return;
      }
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
      ctx.reply('📏 Введите единицу измерения (шт, кг, л, м и т.д.) или отправьте "шт" по умолчанию:');
      return;
    }
    
    if (wiz.step === 'unit') {
      wiz.unit = text || 'шт';
      wiz.step = 'quantity';
      ctx.reply('📊 Введите начальное количество на складе (0 если пока нет):');
      return;
    }
    
    if (wiz.step === 'quantity') {
      const qty = parseFloat(text.replace(',', '.'));
      if (isNaN(qty) || qty < 0) {
        ctx.reply('⚠️ Введите число. Например: 100');
        return;
      }
      
      try {
        nomenclatureModel.addItem(wiz.name, wiz.unit, qty);
        ctx.session.addItemWizard = null;
        ctx.reply(
          `✅ Товар добавлен!\n\n` +
          `📦 Название: ${wiz.name}\n` +
          `📏 Ед.изм: ${wiz.unit}\n` +
          `📊 Остаток: ${qty}`,
          isOwner(ctx) ? getOwnerMenu() : getMainMenu()
        );
      } catch (err) {
        if (err.message.includes('UNIQUE')) {
          ctx.reply('⚠️ Товар с таким названием уже существует!');
        } else {
          ctx.reply('❌ Ошибка при добавлении: ' + err.message);
        }
      }
      return;
    }
  }

  // === Add Department Wizard ===
  if (ctx.session.addDeptWizard) {
    const wiz = ctx.session.addDeptWizard;
    
    if (wiz.step === 'name') {
      try {
        departmentsModel.addDepartment(text);
        ctx.session.addDeptWizard = null;
        ctx.reply(
          `✅ Подразделение добавлено!\n\n🏢 ${text}`,
          isOwner(ctx) ? getOwnerMenu() : getMainMenu()
        );
      } catch (err) {
        if (err.message.includes('UNIQUE')) {
          ctx.reply('⚠️ Подразделение с таким названием уже существует!');
        } else {
          ctx.reply('❌ Ошибка: ' + err.message);
        }
      }
      return;
    }
  }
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
    const part1 = message.substring(0, 4000);
    ctx.reply(part1, { parse_mode: 'HTML' });
    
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
