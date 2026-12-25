using System.Data;
using System.Globalization;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.Data.SqlClient;

var builder = WebApplication.CreateBuilder(args);

//Вход администратора
builder.Services
    .AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie(options =>
    {
        options.Cookie.Name = "barista_admin";
        options.Cookie.HttpOnly = true;                 // JavaScript не может прочитать cookie
        options.Cookie.SameSite = SameSiteMode.Lax;
        options.ExpireTimeSpan = TimeSpan.FromHours(8);
        options.SlidingExpiration = true;

        // Это API
        options.Events.OnRedirectToLogin = context =>
        {
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return Task.CompletedTask;
        };
        options.Events.OnRedirectToAccessDenied = context =>
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return Task.CompletedTask;
        };
    });
builder.Services.AddAuthorization();

// Фоновая служба: раз в 30 секунд переводит заказы в «Ожидает получения»
builder.Services.AddHostedService<OrderStatusUpdater>();

var app = builder.Build();

// Берём строку подключения из appsettings.json
string connectionString = app.Configuration.GetConnectionString("CoffeeShop")
    ?? throw new InvalidOperationException("В appsettings.json нет строки подключения CoffeeShop");

// Порядок важен: сначала определяем, кто пришёл, потом решаем, что ему можно
app.UseAuthentication();
app.UseAuthorization();

// Раздаём статические файлы (HTML, CSS, JS, картинки) из папки wwwroot
app.UseDefaultFiles();
app.UseStaticFiles();


//POST /api/admin/login
app.MapPost("/api/admin/login", async (LoginRequest req, HttpContext http, IConfiguration config) =>
{
    string expected = config["Admin:Password"] ?? "";
    bool ok = expected.Length > 0 && PasswordCheck.AreEqual(req.Password ?? "", expected);

    if (!ok)
    {
        await Task.Delay(500); // небольшая задержка затрудняет перебор паролей
        return Results.Json(new { error = "Неверный пароль." }, statusCode: StatusCodes.Status401Unauthorized);
    }

    var claims = new List<Claim>
    {
        new(ClaimTypes.Name, "admin"),
        new(ClaimTypes.Role, "admin")
    };
    var identity = new ClaimsIdentity(claims, CookieAuthenticationDefaults.AuthenticationScheme);
    await http.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, new ClaimsPrincipal(identity));

    return Results.NoContent();
});

//POST /api/admin/logout
app.MapPost("/api/admin/logout", async (HttpContext http) =>
{
    await http.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
    return Results.NoContent();
});

//GET /api/admin/me
// Проверка для админ панели
app.MapGet("/api/admin/me", () => Results.NoContent()).RequireAuthorization();

//GET /api/categories
app.MapGet("/api/categories", async () =>
{
    var result = new List<CategoryDto>();

    await using var conn = new SqlConnection(connectionString);
    await conn.OpenAsync();

    // Порядок кнопок на странице совпадает с порядком в справочнике
    const string sql = "SELECT CategoryID, CategoryName FROM Categories ORDER BY CategoryID";
    await using var cmd = new SqlCommand(sql, conn);
    await using var reader = await cmd.ExecuteReaderAsync();

    while (await reader.ReadAsync())
    {
        result.Add(new CategoryDto(
            reader.GetInt32(0),
            reader.GetString(1)));
    }

    return Results.Ok(result);
});

//GET /api/services
app.MapGet("/api/services", async () =>
{
    var result = new List<ServiceDto>();

    await using var conn = new SqlConnection(connectionString);
    await conn.OpenAsync();

    const string sql = @"
        SELECT s.ServiceID, s.CategoryID, c.CategoryName,
               s.Title, s.Description, s.Price, s.ImageURL
        FROM   Services AS s
        INNER JOIN Categories AS c ON c.CategoryID = s.CategoryID
        ORDER BY s.CategoryID, s.Title";
    await using var cmd = new SqlCommand(sql, conn);
    await using var reader = await cmd.ExecuteReaderAsync();

    while (await reader.ReadAsync())
    {
        result.Add(new ServiceDto(
            reader.GetInt32(0),
            reader.GetInt32(1),
            reader.GetString(2),
            reader.GetString(3),
            reader.IsDBNull(4) ? null : reader.GetString(4),
            reader.GetDecimal(5),
            reader.IsDBNull(6) ? null : reader.GetString(6)));
    }

    return Results.Ok(result);
});

//GET /api/statuses
app.MapGet("/api/statuses", async () =>
{
    var result = new List<StatusDto>();

    await using var conn = new SqlConnection(connectionString);
    await conn.OpenAsync();

    await using var cmd = new SqlCommand("SELECT StatusID, StatusName FROM Statuses ORDER BY StatusID", conn);
    await using var reader = await cmd.ExecuteReaderAsync();

    while (await reader.ReadAsync())
    {
        result.Add(new StatusDto(reader.GetInt32(0), reader.GetString(1)));
    }

    return Results.Ok(result);
});

//POST /api/orders
// Создание заявки (доступно всем). Браузер присылает JSON, ASP.NET сам превращает его в CreateOrderRequest.
app.MapPost("/api/orders", async (CreateOrderRequest req) =>
{

    string name = (req.ClientName ?? "").Trim();
    if (!Regex.IsMatch(name, @"^[\p{L}\s'-]{2,100}$"))
        return Results.BadRequest(new { error = "Имя: от 2 до 100 символов, только буквы, пробел и дефис." });

    
    string? phone = PhoneHelper.Normalize(req.ClientPhone);
    if (phone is null)
        return Results.BadRequest(new { error = "Введите 10 цифр номера: +7 (999) 123-45-67, 8 999 123-45-67 или 999 123-45-67." });

    if (!DateTime.TryParse(req.OrderDate, CultureInfo.InvariantCulture, DateTimeStyles.None, out DateTime orderDate))
        return Results.BadRequest(new { error = "Некорректная дата." });
    if (orderDate <= DateTime.Now)
        return Results.BadRequest(new { error = "Дата и время должны быть в будущем." });

    string? comment = string.IsNullOrWhiteSpace(req.Comment) ? null : req.Comment.Trim();
    if (comment is { Length: > 500 })
        return Results.BadRequest(new { error = "Комментарий не длиннее 500 символов." });

    //Запись в БД
    try
    {
        await using var conn = new SqlConnection(connectionString);
        await conn.OpenAsync();

        // StatusID не указываем: сработает DEFAULT 1 («Новая»).
        // OUTPUT INSERTED.OrderID возвращает номер только что созданной заявки.
        const string sql = @"
            INSERT INTO Orders (ServiceID, ClientName, ClientPhone, OrderDate, Comment)
            OUTPUT INSERTED.OrderID
            VALUES (@serviceId, @name, @phone, @orderDate, @comment)";
        await using var cmd = new SqlCommand(sql, conn);
        cmd.Parameters.AddWithValue("@serviceId", req.ServiceId);
        cmd.Parameters.AddWithValue("@name", name);
        cmd.Parameters.AddWithValue("@phone", phone);
        cmd.Parameters.AddWithValue("@orderDate", orderDate);
        cmd.Parameters.AddWithValue("@comment", (object?)comment ?? DBNull.Value);

        int newId = (int)(await cmd.ExecuteScalarAsync())!;
        return Results.Created($"/api/orders/{newId}", new { orderId = newId });
    }
    catch (SqlException ex) when (ex.Number == 547) // нарушение внешнего ключа
    {
        return Results.BadRequest(new { error = "Выбранный товар не существует." });
    }
});

//GET /api/orders
// Запрос из database.sql
app.MapGet("/api/orders", async () =>
{
    var result = new List<OrderDto>();

    await using var conn = new SqlConnection(connectionString);
    await conn.OpenAsync();

    const string sql = @"
        SELECT o.OrderID, o.ServiceID, s.Title, o.StatusID, st.StatusName,
               o.ClientName, o.ClientPhone, o.OrderDate, o.Comment, o.CreatedAt
        FROM   Orders AS o
        INNER JOIN Services AS s  ON s.ServiceID = o.ServiceID
        INNER JOIN Statuses AS st ON st.StatusID = o.StatusID
        ORDER BY o.CreatedAt DESC, o.OrderID DESC";
    await using var cmd = new SqlCommand(sql, conn);
    await using var reader = await cmd.ExecuteReaderAsync();

    while (await reader.ReadAsync())
    {
        result.Add(new OrderDto(
            reader.GetInt32(0),
            reader.GetInt32(1),
            reader.GetString(2),
            reader.GetInt32(3),
            reader.GetString(4),
            reader.GetString(5),
            reader.GetString(6),
            reader.GetDateTime(7),
            reader.IsDBNull(8) ? null : reader.GetString(8),
            reader.GetDateTime(9)));
    }

    return Results.Ok(result);
}).RequireAuthorization();

//PATCH /api/orders/{id}/status
app.MapMethods("/api/orders/{id:int}/status", new[] { "PATCH" }, async (int id, UpdateStatusRequest req) =>
{
    try
    {
        await using var conn = new SqlConnection(connectionString);
        await conn.OpenAsync();

        const string sql = "UPDATE Orders SET StatusID = @statusId WHERE OrderID = @id";
        await using var cmd = new SqlCommand(sql, conn);
        cmd.Parameters.AddWithValue("@statusId", req.StatusId);
        cmd.Parameters.AddWithValue("@id", id);

        int affected = await cmd.ExecuteNonQueryAsync();
        return affected == 0 ? Results.NotFound(new { error = "Заявка не найдена." }) : Results.NoContent();
    }
    catch (SqlException ex) when (ex.Number == 547)
    {
        return Results.BadRequest(new { error = "Такого статуса не существует." });
    }
}).RequireAuthorization();

//DELETE /api/orders/{id}
app.MapDelete("/api/orders/{id:int}", async (int id) =>
{
    await using var conn = new SqlConnection(connectionString);
    await conn.OpenAsync();

    await using var cmd = new SqlCommand("DELETE FROM Orders WHERE OrderID = @id", conn);
    cmd.Parameters.AddWithValue("@id", id);

    int affected = await cmd.ExecuteNonQueryAsync();
    return affected == 0 ? Results.NotFound(new { error = "Заявка не найдена." }) : Results.NoContent();
}).RequireAuthorization();

app.Run();


//«формы» данных, которые уходят в браузер в виде JSON
record CategoryDto(int CategoryId, string CategoryName);

record ServiceDto(
    int ServiceId,
    int CategoryId,
    string CategoryName,
    string Title,
    string? Description,
    decimal Price,
    string? ImageUrl);

record StatusDto(int StatusId, string StatusName);

record OrderDto(
    int OrderId,
    int ServiceId,
    string ServiceTitle,
    int StatusId,
    string StatusName,
    string ClientName,
    string ClientPhone,
    DateTime OrderDate,
    string? Comment,
    DateTime CreatedAt);

// Что браузер присылает нам
record CreateOrderRequest(int ServiceId, string ClientName, string ClientPhone, string OrderDate, string? Comment);
record UpdateStatusRequest(int StatusId);
record LoginRequest(string? Password);

//Проверка телефона
static class PhoneHelper
{
    // Приводит номер к виду +7XXXXXXXXXX. Возвращает null, если номер некорректен.
    public static string? Normalize(string? input)
    {
        // Убираем пробелы, дефисы, скобки и точки
        string raw = Regex.Replace(input ?? "", @"[\s\-().]", "");

        Match match = Regex.Match(raw, @"^(?:\+7|7|8)([0-9]{10})$");   // с кодом страны
        if (!match.Success)
            match = Regex.Match(raw, @"^([0-69][0-9]{9})$");            // без кода: ровно 10 цифр

        return match.Success ? "+7" + match.Groups[1].Value : null;
    }
}

//Сравнение паролей
static class PasswordCheck
{
    // Сравниваем хеши за одинаковое время: так по скорости ответа нельзя угадать пароль по буквам
    public static bool AreEqual(string provided, string expected)
    {
        byte[] a = SHA256.HashData(Encoding.UTF8.GetBytes(provided));
        byte[] b = SHA256.HashData(Encoding.UTF8.GetBytes(expected));
        return CryptographicOperations.FixedTimeEquals(a, b);
    }
}

//Фоновая служба
// Работает вместе с сервером и раз в 30 секунд вызывает хранимую процедуру:
// заказы, у которых наступило время получения, получают статус «Ожидает получения».
class OrderStatusUpdater(IConfiguration config, ILogger<OrderStatusUpdater> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        string connectionString = config.GetConnectionString("CoffeeShop")!;
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(30));

        do
        {
            try
            {
                await using var conn = new SqlConnection(connectionString);
                await conn.OpenAsync(stoppingToken);

                await using var cmd = new SqlCommand("usp_MarkWaitingOrders", conn)
                {
                    CommandType = CommandType.StoredProcedure
                };
                int updated = (int)(await cmd.ExecuteScalarAsync(stoppingToken))!;

                if (updated > 0)
                    logger.LogInformation("Заказов переведено в «Ожидает получения»: {Count}", updated);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // Ошибка не должна ронять сервер: пишем в лог и пробуем снова через 30 секунд
                logger.LogError(ex, "Не удалось обновить статусы заказов");
            }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));
    }
}
