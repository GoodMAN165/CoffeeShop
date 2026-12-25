'use strict';

/* =====================================================================
   Страница 3: админ-панель.
   1) Проверяет, вошёл ли администратор, и показывает форму входа или панель.
   2) В панели показывает заявки из БД, позволяет менять статус, выдавать и удалять.
   Использует getJson, sendJson, errorMessage, showToast из common.js.

   Важно: безопасность обеспечивает СЕРВЕР, а не эта страница. Закрытые адреса API
   без входа отвечают кодом 401, так что скрыть панель в JS мало, а подделать вход нельзя.
   ===================================================================== */

// Названия статусов (должны совпадать со справочником Statuses в базе)
const STATUS_DONE      = 'Выполнена';
const STATUS_CANCELLED = 'Отменена';

// Как часто страница сама обновляет таблицу (миллисекунды)
const AUTO_REFRESH_MS = 30_000;

// ---------- Состояние ----------
const state = {
  authed: false,       // вошёл ли администратор
  orders: [],          // все заявки
  statuses: [],        // справочник статусов
  filterStatusId: 0    // 0 = показывать все
};

// ---------- Элементы ----------
const loginSection = document.getElementById('login-section');
const panelSection = document.getElementById('panel-section');
const loginForm    = document.getElementById('login-form');
const passwordInput = document.getElementById('password');
const loginError   = document.getElementById('login-error');
const loginBtn     = document.getElementById('login-btn');
const logoutBtn    = document.getElementById('logout-btn');

const tbody        = document.getElementById('orders-body');
const rowTemplate  = document.getElementById('row-template');
const filterSelect = document.getElementById('status-filter');
const refreshBtn   = document.getElementById('refresh-btn');
const counter      = document.getElementById('counter');
const emptyMsg     = document.getElementById('empty');
const errorMsg     = document.getElementById('error');

// «24.12.2026, 09:30»
const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' });

// =====================================================================
// 1. Вход и выход
// =====================================================================
function showLogin(message = '') {
  state.authed = false;
  state.orders = [];
  tbody.replaceChildren();               // не оставляем данные заявок в разметке
  panelSection.hidden = true;
  loginSection.hidden = false;
  loginError.textContent = message;
  passwordInput.value = '';
  passwordInput.focus();
}

function showPanel() {
  state.authed = true;
  loginSection.hidden = true;
  panelSection.hidden = false;
}

// Если сервер ответил 401, значит вход закончился (или его не было): показываем форму входа.
// Возвращает true, если ошибка была именно такой.
function handleAuthError(error) {
  if (error.status === 401) {
    showLogin('Сессия истекла. Войдите снова.');
    return true;
  }
  return false;
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();

  const password = passwordInput.value;
  if (password === '') {
    loginError.textContent = 'Введите пароль.';
    return;
  }

  loginBtn.disabled = true;
  try {
    await sendJson('/api/admin/login', 'POST', { password });
    loginError.textContent = '';
    passwordInput.value = '';
    showPanel();
    await loadAll();
  } catch (error) {
    loginError.textContent = errorMessage(error);   // «Неверный пароль.» приходит с сервера
    passwordInput.select();
  } finally {
    loginBtn.disabled = false;
  }
});

logoutBtn.addEventListener('click', async () => {
  try {
    await sendJson('/api/admin/logout', 'POST');
  } catch (error) {
    console.error(error);                // даже если запрос не дошёл, форму входа показываем
  }
  showLogin();
  showToast('Вы вышли из админ-панели');
});

// При открытии страницы спрашиваем сервер: «я уже вошёл?»
async function checkAuth() {
  try {
    const response = await fetch('/api/admin/me');
    if (response.ok) {
      showPanel();
      await loadAll();
    } else {
      showLogin();
    }
  } catch (error) {
    console.error(error);
    showLogin('Нет связи с сервером. Проверьте, что он запущен.');
  }
}

// =====================================================================
// 2. Вспомогательные функции по статусам
// =====================================================================
function findStatusByName(name) {
  return state.statuses.find(s => s.statusName === name);
}

// Заказ закрыт, если он выполнен или отменён: выдавать его уже не нужно
function isFinalStatus(statusId) {
  const status = state.statuses.find(s => s.statusId === statusId);
  return status?.statusName === STATUS_DONE || status?.statusName === STATUS_CANCELLED;
}

// Цвет выпадающего списка зависит от статуса: классы status--1 ... status--4
function applyStatusClass(select, statusId) {
  select.className = `status-select status--${statusId}`;
}

// =====================================================================
// 3. Фильтр по статусу
// =====================================================================
function renderFilter() {
  filterSelect.replaceChildren();

  const all = document.createElement('option');
  all.value = 0;
  all.textContent = 'Все статусы';
  filterSelect.append(all);

  for (const status of state.statuses) {
    const option = document.createElement('option');
    option.value = status.statusId;
    option.textContent = status.statusName;
    filterSelect.append(option);
  }
  filterSelect.value = state.filterStatusId;
}

filterSelect.addEventListener('change', () => {
  state.filterStatusId = Number(filterSelect.value);
  renderOrders();
});

// =====================================================================
// 4. Строка таблицы
// =====================================================================
function createRow(order) {
  const row = rowTemplate.content.firstElementChild.cloneNode(true);

  row.querySelector('.col-id').textContent      = order.orderId;
  row.querySelector('.col-service').textContent = order.serviceTitle;
  row.querySelector('.col-client').textContent  = order.clientName;
  row.querySelector('.col-phone').textContent   = order.clientPhone;
  row.querySelector('.col-date').textContent    = dateFormat.format(new Date(order.orderDate));
  row.querySelector('.col-comment').textContent = order.comment ?? '—';
  row.querySelector('.col-created').textContent = dateFormat.format(new Date(order.createdAt));

  const select    = row.querySelector('.status-select');
  const issueBtn  = row.querySelector('.btn--issue');
  const deleteBtn = row.querySelector('.btn--danger');

  for (const status of state.statuses) {
    const option = document.createElement('option');
    option.value = status.statusId;
    option.textContent = status.statusName;
    select.append(option);
  }
  select.value = order.statusId;
  applyStatusClass(select, order.statusId);

  // Кнопка «Выдать» нужна только у незакрытых заказов
  const syncIssueButton = () => { issueBtn.hidden = isFinalStatus(order.statusId); };
  syncIssueButton();

  // --- Смена статуса (общая для выпадающего списка и кнопки «Выдать») ---
  async function setStatus(newStatusId) {
    const oldStatusId = order.statusId;
    if (newStatusId === oldStatusId) return;

    select.disabled = true;
    issueBtn.disabled = true;
    try {
      await sendJson(`/api/orders/${order.orderId}/status`, 'PATCH', { statusId: newStatusId });

      // Сервер подтвердил: обновляем локальные данные и вид строки
      const status = state.statuses.find(s => s.statusId === newStatusId);
      order.statusId = newStatusId;
      order.statusName = status.statusName;
      select.value = newStatusId;
      applyStatusClass(select, newStatusId);
      syncIssueButton();
      showToast(`Заявка №${order.orderId}: статус «${status.statusName}»`);

      // Если включён фильтр и заявка в него больше не попадает, перерисовываем таблицу
      if (state.filterStatusId !== 0 && state.filterStatusId !== newStatusId) {
        renderOrders();
      }
    } catch (error) {
      select.value = oldStatusId;           // откатываем выбор: в базе ничего не изменилось
      if (!handleAuthError(error)) showToast(errorMessage(error), 'error');
    } finally {
      select.disabled = false;
      issueBtn.disabled = false;
    }
  }

  select.addEventListener('change', () => setStatus(Number(select.value)));

  // --- Выдача заказа: клиент пришёл и забрал ---
  issueBtn.addEventListener('click', () => {
    const done = findStatusByName(STATUS_DONE);
    if (done) setStatus(done.statusId);
  });

  // --- Удаление ---
  deleteBtn.addEventListener('click', async () => {
    const question = `Удалить заявку №${order.orderId} (${order.clientName})? Это действие нельзя отменить.`;
    if (!confirm(question)) return;

    deleteBtn.disabled = true;
    try {
      await sendJson(`/api/orders/${order.orderId}`, 'DELETE');
      state.orders = state.orders.filter(o => o.orderId !== order.orderId);
      renderOrders();
      showToast(`Заявка №${order.orderId} удалена`);
    } catch (error) {
      deleteBtn.disabled = false;
      if (!handleAuthError(error)) showToast(errorMessage(error), 'error');
    }
  });

  return row;
}

// =====================================================================
// 5. Отрисовка таблицы и загрузка данных
// =====================================================================
function renderOrders() {
  const list = state.filterStatusId === 0
    ? state.orders
    : state.orders.filter(o => o.statusId === state.filterStatusId);

  tbody.replaceChildren();
  for (const order of list) {
    tbody.append(createRow(order));
  }

  emptyMsg.hidden = list.length > 0;
  counter.textContent = `Показано: ${list.length} из ${state.orders.length}`;
}

async function loadAll() {
  errorMsg.hidden = true;
  try {
    const [statuses, orders] = await Promise.all([
      getJson('/api/statuses'),
      getJson('/api/orders')          // закрытый адрес: без входа вернёт 401
    ]);
    state.statuses = statuses;
    state.orders = orders;
    renderFilter();
    renderOrders();
  } catch (error) {
    if (handleAuthError(error)) return;
    console.error(error);
    errorMsg.textContent = 'Не удалось загрузить заявки. Проверьте, что сервер запущен.';
    errorMsg.hidden = false;
  }
}

refreshBtn.addEventListener('click', async () => {
  refreshBtn.disabled = true;
  await loadAll();
  refreshBtn.disabled = false;
  if (state.authed) showToast('Данные обновлены');
});

// Автообновление: на сервере статусы меняются сами, показываем это без нажатия кнопки.
// Пока администратор выбирает статус в выпадающем списке, таблицу не трогаем.
setInterval(() => {
  if (!state.authed) return;
  if (!document.activeElement?.matches('select')) loadAll();
}, AUTO_REFRESH_MS);

checkAuth();
