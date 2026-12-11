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

// Кастомная сессия в памяти (надёжнее чем стандартная session())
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

// Состояния пользователя хранятся в session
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
// ОБРАБОТЧИКИ КОМАНД
// ==========================================

// /start и /help
bot.start((ctx) => {
  const isOwner = ctx.from.id === config.OWNER_ID;
  const keyboard = isOwner ? getOwnerMenu() : getMainMenu();
  ctx.reply(
    `👋 Добро пожаловать, ${ctx.from.first_name}!\n\n` +
    `🤖 Бот складского учёта ТМЦ\n\n` +
    `📦 Нажмите «Передать ТМЦ» для оформления передачи\n` +
    (isOwner ? `\n🔑 Вы — владелец склада. Доступны дополнительные команды:\n` +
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
    `📦 *Передать ТМЦ* — оформить передачу товара подразделению\n` +
    `📊 *Мои последние передачи* — история ваших передач\n\n` +
    (ctx.from.id === config.OWNER_ID ? 
    `🔑 *Команды владельца:*\n` +
    `/report — отчёт за произвольный период\n` +
    `/additem — добавить товар в номенклатуру\n` +
    `/adddept — добавить подразделение\n` +
    `/balance — текущие остатки\n` +
    `/export — экспорт в CSV\n` : ''),
    { parse_mode: 'Markdown' }
  );
});

// ==========================================
// ОСНОВНОЙ FSM ПРОЦЕСС ПЕРЕДАЧИ ТМЦ
// ==========================================

// Кнопка "Передать ТМЦ"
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

// Отмена на любом этапе
bot.hears('❌ Отмена', (ctx) => {
  resetWizard(ctx);
  const isOwner = ctx.from.id === config.OWNER_ID;
  const keyboard = isOwner ? getOwnerMenu() : getMainMenu();
  ctx.reply('❌ Операция отменена.', keyboard);
});

// Обработка inline callback для отмены
bot.action('cancel_wizard', (ctx) => {
  resetWizard(ctx);
  ctx.answerCbQuery();
  const isOwner = ctx.from.id === config.OWNER_ID;
  const keyboard = isOwner ? getOwnerMenu() : getMainMenu();
  ctx.editMessageText('❌ Операция отменена.');
  ctx.reply('Выберите действие:', keyboard);
});

// Обработка текстовых сообщений в зависимости от состояния
bot.on('text', async (ctx) => {
  const state = getUserState(ctx);
  const text = ctx.message.text;
  
  // Если нет активного состояния — игнорируем (уже обработано через hears)
  if (!state.step) return;

  // === ШАГ 1: Поиск товара ===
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

  // === ШАГ 3: Ввод количества ===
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
    state.searchQuery = '';
    
    ctx.reply(
      `✅ Количество: ${qty} ${state.selectedItem.unit}\n\n` +
      `🔍 Теперь введите название подразделения-получателя:`,
      getCancelButton()
    );
    return;
  }

  // === ШАГ 4: Поиск подразделения ===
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

  // === Обработка команд владельца в режиме ожидания ===
  // (эти команды обрабатываются отдельно ниже)
});

// === ШАГ 2: Выбор товара (callback) ===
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
    `📦 Выбран товар: *${item.name}*\n` +
    `📊 Остаток на складе: ${item.quantity} ${item.unit}\n\n` +
    `Введите количество для передачи:`,
    { parse_mode: 'Markdown' }
  );
});

// === ШАГ 5: Выбор подразделения (callback) ===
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
  
  // Формируем итоговое сообщение для подтверждения
  const now = helpers.getCurrentDateTime();
  const userName = `${ctx.from.first_name}${ctx.from.last_name ? ' ' + ctx.from.last_name : ''}`;
  
  ctx.editMessageText(
    `✅ *Подтвердите передачу:*\n\n` +
    `📦 ТМЦ: *${state.selectedItem.name}*\n` +
    `📊 Кол-во: *${state.quantity} ${state.selectedItem.unit}*\n` +
    `🏢 Подразделение: *${state.selectedDepartment.name}*\n` +
    `👤 Выдал: ${userName}\n` +
    `🕐 Дата: ${now}`,
    { parse_mode: 'Markdown', ...getQuantityConfirmKeyboard() }
  );
});

// === ШАГ 6: Подтверждение и отправка в канал мониторинга ===
bot.action('confirm_quantity', async (ctx) => {
  const state = getUserState(ctx);
  if (state.step !== 'confirm') return ctx.answerCbQuery();
  
  const now = helpers.getCurrentDateTime();
  const userName = `${ctx.from.first_name}${ctx.from.last_name ? ' ' + ctx.from.last_name : ''}`;
  const userUsername = ctx.from.username ? `@${ctx.from.username}` : '';
  
  // Создаём запись в БД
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

  // Уменьшаем остаток на складе
  nomenclatureModel.updateItemQuantity(state.selectedItem.id, -state.quantity);

  // Формируем сообщение для канала мониторинга
  const monitoringMessage = 
    `📦 *ПЕРЕДАЧА ТМЦ*\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `📋 ТМЦ: *${state.selectedItem.name}*\n` +
    `📊 Количество: *${state.quantity} ${state.selectedItem.unit}*\n` +
    `🏢 Подразделение: *${state.selectedDepartment.name}*\n` +
    `👤 Выдал: ${userName} ${userUsername}\n` +
    `🕐 Дата: ${now}\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `№ операции: ${transactionId}`;

  // Отправляем в канал мониторинга
  if (config.MONITORING_CHAT_ID) {
    try {
      await bot.telegram.sendMessage(config.MONITORING_CHAT_ID, monitoringMessage, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error('Ошибка отправки в канал мониторинга:', err.message);
    }
  }

  // Отвечаем пользователю
  ctx.answerCbQuery('✅ Передано!');
  ctx.editMessageText(
    `✅ *Передача оформлена!*\n\n` +
    `📋 ТМЦ: ${state.selectedItem.name}\n` +
    `📊 Кол-во: ${state.quantity} ${state.selectedItem.unit}\n` +
    `🏢 Подразделение: ${state.selectedDepartment.name}\n` +
    `🕐 ${now}\n\n` +
    `№ операции: ${transactionId}`,
    { parse_mode: 'Markdown' }
  );

  // Сбрасываем состояние
  resetWizard(ctx);
  
  const isOwner = ctx.from.id === config.OWNER_ID;
  const keyboard = isOwner ? getOwnerMenu() : getMainMenu();
  ctx.reply('Что дальше?', keyboard);
});

// ==========================================
// МОИ ПОСЛЕДНИЕ ПЕРЕДАЧИ
// ==========================================
bot.hears('📊 Мои последние передачи', (ctx) => {
  const transactions = db.prepare(
    'SELECT * FROM transactions WHERE issued_by_id = ? ORDER BY created_at DESC LIMIT 10'
  ).all(ctx.from.id);

  if (transactions.length === 0) {
    ctx.reply('📭 У вас пока нет передач.');
    return;
  }

  let message = '📊 *Ваши последние передачи:*\n\n';
  transactions.forEach((t, i) => {
    message += `${i + 1}. 📦 ${t.item_name} — ${t.quantity} шт → ${t.department_name}\n`;
    message += `   🕐 ${helpers.formatDateTime(t.created_at)}\n\n`;
  });

  ctx.reply(message, { parse_mode: 'Markdown' });
});

// ==========================================
// КОМАНДЫ ВЛАДЕЛЬЦА
// ==========================================

// Проверка прав владельца
function isOwner(ctx) {
  return ctx.from.id === config.OWNER_ID;
}

// Отчёт за сегодня
bot.hears('📋 Отчёт за сегодня', (ctx) => {
  if (!isOwner(ctx)) return;
  
  const start = helpers.getStartOfDay(0);
  const end = helpers.getEndOfDay(0);
  sendReport(ctx, start, end, '📋 Отчёт за сегодня');
});

// Отчёт за неделю
bot.hears('📋 Отчёт за неделю', (ctx) => {
  if (!isOwner(ctx)) return;
  
  const start = helpers.getStartOfDay(7);
  const end = helpers.getEndOfDay(0);
  sendReport(ctx, start, end, '📋 Отчёт за неделю');
});

// Отчёт за месяц
bot.hears('📋 Отчёт за месяц', (ctx) => {
  if (!isOwner(ctx)) return;
  
  const start = helpers.getStartOfMonth(0);
  const end = helpers.getEndOfDay(0);
  sendReport(ctx, start, end, '📋 Отчёт за текущий месяц');
});

// Отчёт за произвольный период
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

// Обработка дат для произвольного отчёта
bot.on('text', (ctx) => {
  if (!ctx.session) ctx.session = {};
  if (!ctx.session.reportWizard) return;
  const rw = ctx.session.reportWizard;
  
  if (rw.step === 'start_date') {
    const parsed = parseDate(ctx.message.text);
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
    const parsed = parseDate(ctx.message.text);
    if (!parsed) {
      ctx.reply('⚠️ Неверный формат даты. Используйте ДД.ММ.ГГГГ');
      return;
    }
    rw.endDate = parsed;
    ctx.session.reportWizard = null;
    sendReport(ctx, rw.startDate, rw.endDate, '📋 Произвольный отчёт');
    return;
  }
});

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
  
  message += `📦 *Расход по товарам:*\n`;
  summary.forEach(s => {
    message += `• ${s.item_name}: ${s.total_quantity} шт (${s.operations_count} опер.)\n`;
  });
  
  message += `\n🏢 *По подразделениям:*\n`;
  deptSummary.forEach(s => {
    message += `• ${s.department_name}: ${s.total_quantity} шт (${s.operations_count} опер.)\n`;
  });

  // Разбиваем на части если слишком длинное
  if (message.length > 4000) {
    const part1 = message.substring(0, 4000);
    ctx.reply(part1, { parse_mode: 'Markdown' });
    
    let detail = `📝 *Детализация:*\n`;
    transactions.forEach(t => {
      detail += `${helpers.formatDateTime(t.created_at)} | ${t.item_name} | ${t.quantity} шт → ${t.department_name} | ${t.issued_by_name}\n`;
    });
    
    // Отправляем детализацию частями
    while (detail.length > 0) {
      const chunk = detail.substring(0, 4000);
      detail = detail.substring(4000);
      ctx.reply(chunk, { parse_mode: 'Markdown' });
    }
  } else {
    message += `\n📝 *Детализация:*\n`;
    transactions.forEach(t => {
      message += `${helpers.formatDateTime(t.created_at)} | ${t.item_name} | ${t.quantity} шт → ${t.department_name} | ${t.issued_by_name}\n`;
    });
    ctx.reply(message, { parse_mode: 'Markdown' });
  }
}

// Остатки на складе
bot.hears('🗃 Остатки на складе', (ctx) => {
  if (!isOwner(ctx)) return;
  
  const items = nomenclatureModel.getAllItems();
  
  if (items.length === 0) {
    ctx.reply('📭 Номенклатура пуста. Добавьте товары через /additem');
    return;
  }

  let message = '🗃 *Остатки на складе:*\n\n';
  items.forEach(item => {
    const status = item.quantity <= 0 ? '🔴' : item.quantity <= 5 ? '🟡' : '🟢';
    message += `${status} ${item.name}: ${item.quantity} ${item.unit}\n`;
  });

  if (message.length > 4000) {
    ctx.reply(message.substring(0, 4000), { parse_mode: 'Markdown' });
  } else {
    ctx.reply(message, { parse_mode: 'Markdown' });
  }
});

// /balance - остатки
bot.command('balance', (ctx) => {
  if (!isOwner(ctx)) return;
  
  const items = nomenclatureModel.getAllItems();
  
  if (items.length === 0) {
    ctx.reply('📭 Номенклатура пуста.');
    return;
  }

  let message = '🗃 *Остатки на складе:*\n\n';
  items.forEach(item => {
    const status = item.quantity <= 0 ? '🔴' : item.quantity <= 5 ? '🟡' : '🟢';
    message += `${status} ${item.name}: ${item.quantity} ${item.unit}\n`;
  });

  ctx.reply(message, { parse_mode: 'Markdown' });
});

// /report - отчёт
bot.command('report', (ctx) => {
  if (!isOwner(ctx)) return;
  
  ctx.session.reportWizard = { step: 'start_date' };
  ctx.reply(
    '📅 Введите начальную дату (ДД.ММ.ГГГГ):\n' +
    'Например: 01.01.2025'
  );
});

// /additem - добавить товар
bot.command('additem', (ctx) => {
  if (!isOwner(ctx)) return;
  
  ctx.session.addItemWizard = { step: 'name' };
  ctx.reply(
    '➕ Добавление товара в номенклатуру\n\n' +
    'Введите название товара:',
    getCancelButton()
  );
});

// /adddept - добавить подразделение
bot.command('adddept', (ctx) => {
  if (!isOwner(ctx)) return;
  
  ctx.session.addDeptWizard = { step: 'name' };
  ctx.reply(
    '➕ Добавление подразделения\n\n' +
    'Введите название подразделения:',
    getCancelButton()
  );
});

// /export - экспорт в CSV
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

// Кнопка "Экспорт в CSV"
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

// Кнопка "Добавить товар"
bot.hears('⚙️ Добавить товар', (ctx) => {
  if (!isOwner(ctx)) return;
  
  ctx.session.addItemWizard = { step: 'name' };
  ctx.reply(
    '➕ Добавление товара в номенклатуру\n\n' +
    'Введите название товара:',
    getCancelButton()
  );
});

// Кнопка "Добавить подразделение"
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
// ОБРАБОТКА WIZARDS (добавление товара/подразделения)
// ==========================================

// Обработка добавления товара
bot.on('text', (ctx) => {
  if (!ctx.session) ctx.session = {};
  const wiz = ctx.session.addItemWizard;
  if (!wiz) return;
  
  if (wiz.step === 'name') {
    wiz.name = ctx.message.text;
    wiz.step = 'unit';
    ctx.reply('📏 Введите единицу измерения (шт, кг, л, м и т.д.) или отправьте "шт" по умолчанию:');
    return;
  }
  
  if (wiz.step === 'unit') {
    wiz.unit = ctx.message.text || 'шт';
    wiz.step = 'quantity';
    ctx.reply('📊 Введите начальное количество на складе (0 если пока нет):');
    return;
  }
  
  if (wiz.step === 'quantity') {
    const qty = parseFloat(ctx.message.text.replace(',', '.'));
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
});

// Обработка добавления подразделения
bot.on('text', (ctx) => {
  if (!ctx.session) ctx.session = {};
  const wiz = ctx.session.addDeptWizard;
  if (!wiz) return;
  
  if (wiz.step === 'name') {
    try {
      departmentsModel.addDepartment(ctx.message.text);
      ctx.session.addDeptWizard = null;
      ctx.reply(
        `✅ Подразделение добавлено!\n\n🏢 ${ctx.message.text}`,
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
});

// ==========================================
// ОБРАБОТКА ОШИБОК
// ==========================================
bot.catch((err, ctx) => {
  console.error('Bot error:', err);
  ctx.reply('⚠️ Произошла ошибка. Попробуйте ещё раз или нажмите ❌ Отмена').catch(() => {});
});

// ==========================================
// ЗАПУСК БОТА
// ==========================================

// Запуск
bot.launch().then(() => {
  console.log('✅ Бот запущен!');
  console.log(`👤 Владелец: ${config.OWNER_ID || 'не задан'}`);
  console.log(`📢 Канал мониторинга: ${config.MONITORING_CHAT_ID || 'не задан'}`);
});

// Корректное завершение
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
