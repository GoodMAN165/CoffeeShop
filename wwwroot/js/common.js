'use strict';

/* =====================================================================
   Общие функции для страниц «Заказ» и «Админ-панель».
   ===================================================================== */

// Форматирование цены: 210 -> «210 ₽»
const priceFormat = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  maximumFractionDigits: 0
});

// GET-запрос, возвращает разобранный JSON. При ошибке сервера бросает исключение.
async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    const error = new Error(`Ошибка ${response.status} при загрузке ${url}`);
    error.status = response.status;   // по коду страницы понимают, что случилось (например, 401 = нужен вход)
    throw error;
  }
  return response.json();
}

// Запрос с изменением данных (POST, PATCH, DELETE). body необязателен.
// Если сервер ответил ошибкой, бросает Error с текстом, который прислал сервер.
async function sendJson(url, method, body) {
  const hasBody = body !== undefined;
  const response = await fetch(url, {
    method,
    headers: hasBody ? { 'Content-Type': 'application/json' } : {},
    body: hasBody ? JSON.stringify(body) : undefined
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const error = new Error(data.error ?? `Ошибка сервера (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return response;
}

// Понятный текст ошибки для пользователя
function errorMessage(error) {
  // TypeError бросает сам fetch, когда сервер недоступен
  return error instanceof TypeError ? 'Нет связи с сервером. Попробуйте позже.' : error.message;
}

// Всплывающее уведомление в углу экрана. type: 'success' или 'error'.
function showToast(message, type = 'success') {
  const toast = document.createElement('div');
  toast.className = `toast toast--${type}`;
  toast.setAttribute('role', 'status');
  toast.textContent = message;
  document.body.append(toast);

  // Класс добавляем на следующем кадре, чтобы сработала CSS-анимация появления
  requestAnimationFrame(() => toast.classList.add('toast--visible'));

  setTimeout(() => {
    toast.classList.remove('toast--visible');
    setTimeout(() => toast.remove(), 300); // удаляем после анимации исчезновения
  }, 4000);
}
