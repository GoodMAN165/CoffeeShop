/* =====================================================================
   database.sql - Мини-каталог и оформление заказов (кофейня "Бариста")
   Запускать в SSMS целиком (F5). Скрипт можно выполнять повторно:
   старая версия базы будет удалена и создана заново.

   Жизненный цикл заказа:
     Новая -> Ожидает получения -> Выполнена   (или Отменена)
   Перевод "Новая" -> "Ожидает получения" делает процедура usp_MarkWaitingOrders,
   когда наступило время получения заказа.
   ===================================================================== */

-- ---------------------------------------------------------------------
-- 0. Создание базы данных
-- ---------------------------------------------------------------------
USE master;
GO

IF DB_ID(N'CoffeeShop') IS NOT NULL
BEGIN
    -- выгоняем все подключения, иначе DROP DATABASE может не пройти
    ALTER DATABASE CoffeeShop SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
    DROP DATABASE CoffeeShop;
END
GO

CREATE DATABASE CoffeeShop;
GO

USE CoffeeShop;
GO

-- ---------------------------------------------------------------------
-- 1. DDL: таблицы (порядок важен: сначала справочники, потом зависимые)
-- ---------------------------------------------------------------------

-- Категории товаров (используются для фильтрации на 1-й странице)
CREATE TABLE Categories
(
    CategoryID   INT           IDENTITY(1,1) NOT NULL,
    CategoryName NVARCHAR(100) NOT NULL,
    CONSTRAINT PK_Categories PRIMARY KEY (CategoryID),
    CONSTRAINT UQ_Categories_CategoryName UNIQUE (CategoryName)
);
GO

-- Статусы заявок (справочник для 3-й страницы)
CREATE TABLE Statuses
(
    StatusID   INT          IDENTITY(1,1) NOT NULL,
    StatusName NVARCHAR(50) NOT NULL,
    CONSTRAINT PK_Statuses PRIMARY KEY (StatusID),
    CONSTRAINT UQ_Statuses_StatusName UNIQUE (StatusName)
);
GO

-- Товары (основной каталог на 1-й странице)
CREATE TABLE Services
(
    ServiceID   INT            IDENTITY(1,1) NOT NULL,
    CategoryID  INT            NOT NULL,
    Title       NVARCHAR(150)  NOT NULL,
    Description NVARCHAR(500)  NULL,
    Price       DECIMAL(10, 2) NOT NULL,
    ImageURL    NVARCHAR(255)  NULL,
    CONSTRAINT PK_Services PRIMARY KEY (ServiceID),
    CONSTRAINT FK_Services_Categories FOREIGN KEY (CategoryID)
        REFERENCES Categories (CategoryID),
    CONSTRAINT CK_Services_Price CHECK (Price >= 0)
);
GO

-- Заказы (формируются на 2-й странице, выводятся на 3-й)
CREATE TABLE Orders
(
    OrderID     INT           IDENTITY(1,1) NOT NULL,
    ServiceID   INT           NOT NULL,
    StatusID    INT           NOT NULL CONSTRAINT DF_Orders_StatusID DEFAULT 1,
    ClientName  NVARCHAR(100) NOT NULL,
    ClientPhone VARCHAR(20)   NOT NULL,
    OrderDate   DATETIME      NOT NULL,
    Comment     NVARCHAR(500) NULL,
    CreatedAt   DATETIME      NOT NULL CONSTRAINT DF_Orders_CreatedAt DEFAULT GETDATE(),
    CONSTRAINT PK_Orders PRIMARY KEY (OrderID),
    CONSTRAINT FK_Orders_Services FOREIGN KEY (ServiceID)
        REFERENCES Services (ServiceID),
    CONSTRAINT FK_Orders_Statuses FOREIGN KEY (StatusID)
        REFERENCES Statuses (StatusID),
    -- Номер хранится в едином виде +7XXXXXXXXXX (10 цифр после +7)
    CONSTRAINT CK_Orders_ClientPhone
        CHECK (ClientPhone LIKE '+7[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]')
);
GO

-- Индексы на внешние ключи: ускоряют JOIN и фильтрацию
CREATE INDEX IX_Services_CategoryID ON Services (CategoryID);
CREATE INDEX IX_Orders_ServiceID    ON Orders (ServiceID);
CREATE INDEX IX_Orders_StatusID     ON Orders (StatusID);
GO

-- ---------------------------------------------------------------------
-- 2. Хранимая процедура: заказы, у которых наступило время получения
--    ("Новая" -> "Ожидает получения"). Возвращает число изменённых заказов.
--    Вызывается из приложения автоматически раз в 30 секунд.
-- ---------------------------------------------------------------------
CREATE PROCEDURE usp_MarkWaitingOrders
AS
BEGIN
    SET NOCOUNT ON;

    -- Ищем номера статусов по названию, а не жёстко "1" и "2"
    DECLARE @newId     INT = (SELECT StatusID FROM Statuses WHERE StatusName = N'Новая');
    DECLARE @waitingId INT = (SELECT StatusID FROM Statuses WHERE StatusName = N'Ожидает получения');

    UPDATE Orders
    SET    StatusID = @waitingId
    WHERE  StatusID  = @newId
      AND  OrderDate <= GETDATE();

    SELECT @@ROWCOUNT AS UpdatedCount;
END
GO

-- ---------------------------------------------------------------------
-- 3. DML: тестовые данные
-- ---------------------------------------------------------------------

-- Статусы. ВАЖНО: "Новая" должна получить ID = 1, на него ссылается DEFAULT
INSERT INTO Statuses (StatusName) VALUES
    (N'Новая'),
    (N'Ожидает получения'),
    (N'Выполнена'),
    (N'Отменена');

INSERT INTO Categories (CategoryName) VALUES
    (N'Кофе'),
    (N'Чай и напитки'),
    (N'Десерты'),
    (N'Кофе в зёрнах'),
    (N'Растворимый кофе'),
    (N'Капсулы');

INSERT INTO Services (CategoryID, Title, Description, Price, ImageURL) VALUES
    (1, N'Эспрессо',         N'Классический крепкий кофе, 30 мл.',                  120.00, N'/img/espresso.jpg'),
    (1, N'Капучино',         N'Эспрессо с нежной молочной пенкой, 250 мл.',         210.00, N'/img/cappuccino.jpg'),
    (1, N'Латте',            N'Мягкий кофе с большим количеством молока, 350 мл.',  230.00, N'/img/latte.jpg'),
    (2, N'Чай масала',       N'Чёрный чай со специями и молоком, 300 мл.',          190.00, N'/img/masala.jpg'),
    (2, N'Домашний лимонад', N'Лимон, мята и газированная вода, 400 мл.',           200.00, N'/img/lemonade.jpg'),
    (3, N'Чизкейк',          N'Классический нью-йоркский чизкейк, 120 г.',          280.00, N'/img/cheesecake.jpg'),
    (3, N'Круассан',         N'Свежий масляный круассан с миндалём.',               160.00, N'/img/croissant.jpg'),
    (4, N'Зёрна Эфиопия',    N'Арабика, нотки ягод и цитруса, пачка 250 г.',        650.00, N'/img/ethiopia.jpg'),
    -- Кофе в зёрнах
    (4, N'Bushido Red Katana, зерно 227 г',   N'Арабика и робуста, насыщенный вкус с шоколадной ноткой.',  690.00, N'/img/bushido-red-katana.jpg'),
    (4, N'Venetto Espresso, зерно 1 кг',      N'Классическая обжарка для эспрессо, плотная пенка.',       1790.00, N'/img/venetto-espresso.jpg'),
    -- Растворимый кофе
    (5, N'Nescafé Gold, растворимый 190 г',   N'Сублимированный кофе, мягкий вкус без горчинки.',          890.00, N'/img/nescafe-gold.jpg'),
    (5, N'Nescafé Classic, растворимый 130 г', N'Классический растворимый кофе, пакет.',                   520.00, N'/img/nescafe-classic.jpg'),
    (5, N'Bushido Original, растворимый 100 г', N'Сублимированный кофе, яркий аромат.',                    650.00, N'/img/bushido-original.jpg'),
    -- Капсулы
    (6, N'Nescafé Dolce Gusto Cappuccino, 16 капсул', N'Капсулы для кофемашин Dolce Gusto: кофе и молочная пенка.', 790.00, N'/img/dolce-gusto-cappuccino.jpg'),
    (6, N'Nescafé Dolce Gusto Espresso, 16 капсул',   N'Капсулы для кофемашин Dolce Gusto: крепкий эспрессо.',      790.00, N'/img/dolce-gusto-espresso.jpg'),
    (6, N'Venetto Espresso Intenso, 10 капсул',       N'Капсулы формата Nespresso, насыщенный вкус.',               450.00, N'/img/venetto-capsules.jpg');

-- Даты заданы относительно текущего момента, чтобы демонстрация всегда выглядела правдоподобно:
-- будущие заказы "Новые", прошедшие - ожидают получения, выданы или отменены.
-- У первой заявки StatusID не указан намеренно: сработает DEFAULT = 1 ("Новая")
INSERT INTO Orders (ServiceID, ClientName, ClientPhone, OrderDate, Comment) VALUES
    (2, N'Иван Петров', '+79991234567', DATEADD(HOUR, 3, GETDATE()), N'Без сахара');

INSERT INTO Orders (ServiceID, StatusID, ClientName, ClientPhone, OrderDate, Comment) VALUES
    (3, 1, N'Анна Смирнова',  '+79261112233', DATEADD(DAY, 1, GETDATE()),     N'На овсяном молоке'),
    (6, 2, N'Дмитрий Орлов',  '+79037778899', DATEADD(MINUTE, -30, GETDATE()), NULL),
    (1, 3, N'Мария Козлова',  '+79165554433', DATEADD(DAY, -1, GETDATE()),    N'Двойной'),
    (8, 3, N'Сергей Волков',  '+79859990011', DATEADD(DAY, -2, GETDATE()),    N'Помол под воронку'),
    (7, 4, N'Елена Новикова', '+79031230099', DATEADD(DAY, -1, GETDATE()),    N'Передумала, отмена');
GO

-- ---------------------------------------------------------------------
-- 4. Демонстрационные запросы, которые использует приложение
-- ---------------------------------------------------------------------
/*
-- 4.1. Страница 3: все заявки с названиями товаров и статусов (INNER JOIN)
SELECT  o.OrderID,
        s.Title        AS ServiceTitle,
        st.StatusName,
        o.ClientName,
        o.ClientPhone,
        o.OrderDate,
        o.Comment,
        o.CreatedAt
FROM    Orders   AS o
INNER JOIN Services AS s  ON s.ServiceID = o.ServiceID
INNER JOIN Statuses AS st ON st.StatusID = o.StatusID
ORDER BY o.CreatedAt DESC;

-- 4.2. Страница 1: фильтрация товаров по категории (WHERE)
SELECT  ServiceID, Title, Description, Price, ImageURL
FROM    Services
WHERE   CategoryID = 1;   -- 1 = "Кофе"

-- 4.3. Страница 3: смена статуса заявки (UPDATE), кнопка "Выдать" ставит "Выполнена"
UPDATE Orders SET StatusID = 3 WHERE OrderID = 1;

-- 4.4. Страница 3: удаление заявки (DELETE)
DELETE FROM Orders WHERE OrderID = 6;

-- 4.5. Страница 2: создание заявки (INSERT, статус подставится по DEFAULT)
INSERT INTO Orders (ServiceID, ClientName, ClientPhone, OrderDate, Comment)
VALUES (2, N'Тест', '+79990000000', DATEADD(MINUTE, 2, GETDATE()), NULL);

-- 4.6. Автоматический перевод "Новая" -> "Ожидает получения" (вызывается приложением раз в 30 секунд)
EXEC usp_MarkWaitingOrders;
*/
