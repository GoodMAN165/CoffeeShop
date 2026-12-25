'use strict';

/* =====================================================================
   Страница 2: форма заказа.
   Загружает товары в выпадающий список, проверяет поля и отправляет
   заявку на сервер (POST /api/orders).
   Использует getJson, priceFormat и showToast из common.js.
   ===================================================================== */

// ---------- Элементы формы ----------
const form      = document.getElementById('order-form');
const submitBtn = document.getElementById('submit-btn');
const priceHint = document.getElementById('price-hint');
const priceValue = document.getElementById('price-value');

// Поля по именам из атрибута name: fields.clientName, fields.clientPhone ...
const fields = {
  serviceId:   form.elements.serviceId,
  clientName:  form.elements.clientName,
  clientPhone: form.elements.clientPhone,
  orderDate:   form.elements.orderDate,
  comment:     form.elements.comment
};

let servicesById = new Map(); // serviceId -> товар (нужен для показа цены)

// =====================================================================
// 1. Валидация
// Каждая функция получает значение поля и возвращает текст ошибки
// или пустую строку, если всё в порядке.
// =====================================================================
// Приводит номер к виду +7XXXXXXXXXX. Возвращает null, если номер некорректен.
// Допустимо: +7 и 10 цифр, 7 или 8 и 10 цифр, либо просто 10 цифр (первая не 7 и не 8).
// То же правило проверяет и сервер.
function normalizePhone(value) {
  const raw = value.replace(/[\s\-().]/g, '');             // убираем пробелы, дефисы, скобки, точки
  let match = raw.match(/^(?:\+7|7|8)([0-9]{10})$/);       // с кодом страны
  if (!match) match = raw.match(/^([0-69][0-9]{9})$/);     // без кода: ровно 10 цифр
  return match ? '+7' + match[1] : null;
}

const validators = {
  serviceId(value) {
    return value === '' ? 'Выберите товар из списка.' : '';
  },

  clientName(value) {
    const name = value.trim();
    if (name === '') return 'Введите имя.';
    // \p{L} - любая буква любого алфавита; флаг u включает поддержку Unicode
    if (!/^[\p{L}\s'-]{2,100}$/u.test(name)) {
      return 'Имя: от 2 до 100 символов, только буквы, пробел и дефис.';
    }
    return '';
  },

  clientPhone(value) {
    if (value.trim() === '') return 'Введите номер телефона.';
    if (normalizePhone(value) === null) {
      return 'Введите 10 цифр номера: +7 (999) 123-45-67, 8 999 123-45-67 или 999 123-45-67.';
    }
    return '';
  },

  orderDate(value) {
    if (value === '') return 'Выберите дату и время.';
    const date = new Date(value);               // «2026-12-25T10:00» -> местное время
    if (Number.isNaN(date.getTime())) return 'Некорректная дата.';
    if (date <= new Date()) return 'Дата и время должны быть в будущем.';
    return '';
  },

  comment(value) {
    return value.length > 500 ? 'Комментарий не длиннее 500 символов.' : '';
  }
};

// Показать или убрать ошибку у одного поля. Возвращает true, если поле корректно.
function validateField(name) {
  const field = fields[name];
  const error = validators[name](field.value);

  const wrapper = field.closest('.field');
  wrapper.querySelector('.field__error').textContent = error;
  wrapper.classList.toggle('field--invalid', error !== '');
  field.setAttribute('aria-invalid', error !== '' ? 'true' : 'false');

  return error === '';
}

// Проверить все поля. Фокус ставим на первое неверное.
function validateAll() {
  let firstInvalid = null;
  for (const name of Object.keys(fields)) {
    if (!validateField(name) && firstInvalid === null) {
      firstInvalid = fields[name];
    }
  }
  firstInvalid?.focus();
  return firstInvalid === null;
}

function clearErrors() {
  for (const name of Object.keys(fields)) {
    const wrapper = fields[name].closest('.field');
    wrapper.querySelector('.field__error').textContent = '';
    wrapper.classList.remove('field--invalid');
    fields[name].removeAttribute('aria-invalid');
  }
}

// Проверяем поле, когда пользователь из него вышел (blur),
// а когда он снова вводит текст, ошибку убираем, чтобы не мешала.
for (const name of Object.keys(fields)) {
  fields[name].addEventListener('blur', () => validateField(name));
  fields[name].addEventListener('input', () => {
    const wrapper = fields[name].closest('.field');
    if (wrapper.classList.contains('field--invalid')) validateField(name);
  });
}

// =====================================================================
// 2. Загрузка товаров в выпадающий список и показ цены
// =====================================================================
function updatePrice() {
  const service = servicesById.get(Number(fields.serviceId.value));
  priceHint.hidden = !service;
  if (service) priceValue.textContent = priceFormat.format(service.price);
}

async function loadServices() {
  try {
    const services = await getJson('/api/services');
    servicesById = new Map(services.map(s => [s.serviceId, s]));

    // Группируем товары по категориям: <optgroup> рисует заголовок группы в списке
    const groups = new Map();
    for (const service of services) {
      if (!groups.has(service.categoryName)) groups.set(service.categoryName, []);
      groups.get(service.categoryName).push(service);
    }

    for (const [categoryName, items] of groups) {
      const group = document.createElement('optgroup');
      group.label = categoryName;
      for (const service of items) {
        const option = document.createElement('option');
        option.value = service.serviceId;
        option.textContent = `${service.title} — ${priceFormat.format(service.price)}`;
        group.append(option);
      }
      fields.serviceId.append(group);
    }

    // Если пришли по кнопке «Заказать» с карточки: order.html?serviceId=3
    const preselected = new URLSearchParams(location.search).get('serviceId');
    if (preselected && servicesById.has(Number(preselected))) {
      fields.serviceId.value = preselected;
    }
    updatePrice();
  } catch (error) {
    console.error(error);
    showToast('Не удалось загрузить список товаров. Обновите страницу.', 'error');
  }
}

fields.serviceId.addEventListener('change', updatePrice);

// =====================================================================
// 3. Ограничение выбора даты: раньше «сейчас» выбрать нельзя
// =====================================================================
// Формат для datetime-local: «2026-12-25T10:00» по МЕСТНОМУ времени.
// toISOString() здесь не годится: он отдаёт время по UTC и сдвигает его на часовой пояс.
function toLocalInputValue(date) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
         `T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
fields.orderDate.min = toLocalInputValue(new Date());

// =====================================================================
// 4. Отправка формы
// =====================================================================
form.addEventListener('submit', async (event) => {
  event.preventDefault();          // отменяем стандартную отправку с перезагрузкой страницы

  if (!validateAll()) return;      // есть ошибки: на сервер не отправляем

  const payload = {
    serviceId:   Number(fields.serviceId.value),
    clientName:  fields.clientName.value.trim(),
    clientPhone: normalizePhone(fields.clientPhone.value),   // всегда в виде +7XXXXXXXXXX
    orderDate:   fields.orderDate.value,
    comment:     fields.comment.value.trim() || null   // пустой комментарий -> null (NULL в БД)
  };

  submitBtn.disabled = true;       // защита от двойного нажатия
  try {
    const response = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      // Сервер при ошибке валидации присылает { error: "текст" }
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error ?? `Ошибка сервера (${response.status}).`);
    }

    const { orderId } = await response.json();
    showToast(`Заявка №${orderId} принята! Ждём вас.`);

    form.reset();
    clearErrors();
    updatePrice();
  } catch (error) {
    // TypeError бросает сам fetch, когда сервер недоступен
    const message = error instanceof TypeError
      ? 'Нет связи с сервером. Попробуйте позже.'
      : error.message;
    showToast(message, 'error');
  } finally {
    submitBtn.disabled = false;
  }
});

loadServices();
