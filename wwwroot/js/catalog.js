'use strict';

/* =====================================================================
   Страница 1: каталог.
   Схема работы: данные из БД -> state -> render*() рисует страницу из state.
   Любое действие пользователя меняет state и вызывает перерисовку.
   ===================================================================== */

// ---------- Состояние страницы ----------
const state = {
  services: [],     // все товары, пришедшие с сервера
  categories: [],   // все категории
  categoryId: 0,    // выбранная категория (0 = «Все»)
  query: ''         // текст из строки поиска
};

// ---------- Ссылки на элементы страницы (аналог x:Name в WPF) ----------
const searchInput   = document.getElementById('search');
const categoriesBox = document.getElementById('categories');
const cardsBox      = document.getElementById('cards');
const emptyMsg      = document.getElementById('empty');
const errorMsg      = document.getElementById('error');
const cardTemplate  = document.getElementById('card-template');

// Форматирование цены: 210 -> «210 ₽»
const priceFormat = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  maximumFractionDigits: 0
});

// ---------- Запрос к серверу ----------
async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Ошибка ${response.status} при загрузке ${url}`);
  }
  return response.json();
}

// ---------- Отрисовка кнопок категорий ----------
function renderCategories() {
  categoriesBox.replaceChildren(); // очищаем контейнер

  // Добавляем пункт «Все» перед категориями из БД
  const items = [{ categoryId: 0, categoryName: 'Все' }, ...state.categories];

  for (const category of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip';
    if (category.categoryId === state.categoryId) {
      button.classList.add('chip--active');
    }
    button.textContent = category.categoryName;

    button.addEventListener('click', () => {
      state.categoryId = category.categoryId;
      renderCategories(); // перерисовать кнопки (сменится активная)
      renderCards();      // перерисовать карточки
    });

    categoriesBox.append(button);
  }
}

// ---------- Фильтрация (в браузере, без обращения к серверу) ----------
function getFilteredServices() {
  const q = state.query.trim().toLowerCase();

  return state.services.filter(service => {
    const matchCategory =
      state.categoryId === 0 || service.categoryId === state.categoryId;

    const matchQuery =
      q === '' ||
      service.title.toLowerCase().includes(q) ||
      service.categoryName.toLowerCase().includes(q);

    return matchCategory && matchQuery;
  });
}

// ---------- Картинка карточки (с запасным вариантом) ----------
function fillMedia(container, service) {
  const showPlaceholder = () => {
    container.replaceChildren();
    container.classList.add('card__media--empty'); // заглушку (эмодзи) рисует CSS, см. assets.css
  };

  if (!service.imageUrl) {
    showPlaceholder();
    return;
  }

  const img = document.createElement('img');
  img.src = service.imageUrl;
  img.alt = service.title;
  img.loading = 'lazy';
  img.addEventListener('error', showPlaceholder); // файла нет -> показываем заглушку
  container.append(img);
}

// ---------- Отрисовка карточек ----------
function renderCards() {
  const list = getFilteredServices();
  cardsBox.replaceChildren();

  for (const service of list) {
    // Клонируем шаблон из HTML и заполняем данными
    const card = cardTemplate.content.cloneNode(true);

    card.querySelector('.card__category').textContent = service.categoryName;
    card.querySelector('.card__title').textContent = service.title;
    card.querySelector('.card__description').textContent = service.description ?? '';
    card.querySelector('.card__price').textContent = priceFormat.format(service.price);
    card.querySelector('.card__order').href = `order.html?serviceId=${service.serviceId}`;
    fillMedia(card.querySelector('.card__media'), service);

    cardsBox.append(card);
  }

  emptyMsg.hidden = list.length > 0; // показываем «Ничего не найдено», если список пуст
}

// ---------- Поиск в реальном времени ----------
// Событие input срабатывает на каждое изменение текста
searchInput.addEventListener('input', () => {
  state.query = searchInput.value;
  renderCards();
});

// ---------- Запуск ----------
async function init() {
  try {
    // Два запроса идут параллельно
    const [categories, services] = await Promise.all([
      getJson('/api/categories'),
      getJson('/api/services')
    ]);

    state.categories = categories;
    state.services = services;

    renderCategories();
    renderCards();
  } catch (error) {
    console.error(error);
    errorMsg.textContent = 'Не удалось загрузить меню. Попробуйте обновить страницу.';
    errorMsg.hidden = false;
  }
}

init();
