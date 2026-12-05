# Лабораторная работа №4. Демонстрация сценариев

## Состав запуска

- `catalog-service` — каталог товаров и цены.
- `inventory-service` — остатки, резервирование и освобождение резерва.
- `order-service` — заказ и координация саги.
- `payment-service` — обработка команды оплаты через мок платёжного провайдера.
- `notification-service` — регистрация уведомлений; вместо реального SMTP используется мок.
- `api-gateway` — единственная опубликованная клиентская точка входа.
- `mock-broker` — in-memory имитация брокера сообщений с очередью, подтверждением (ack) и повторной выдачей неподтверждённого сообщения.

Все бизнес-сервисы хранят свои данные отдельно в памяти процесса. Общей БД нет. После перезапуска контейнеров данные сбрасываются. Это допустимая упрощённая реализация для данной лабораторной работы.

## Запуск

Из каталога `project3-microservices` (PowerShell в Windows):

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
docker compose up --build -d
docker compose ps
```

Проверка кода без Docker (требуется Node.js 20 или новее):

```powershell
npm test
```

Команда запускает модульные и интеграционные тесты, включая оба результата саги.

Проверка Gateway:

```powershell
Invoke-RestMethod -Uri "http://localhost:8080/health"
Invoke-RestMethod -Uri "http://localhost:8080/api/v1/products"
```

Внешний порт опубликован только у `api-gateway`. Бизнес-сервисы и mock broker доступны только во внутренней Docker-сети.

## Сценарий 1. Успешное оформление заказа (happy path)

PowerShell:

```powershell
$body = @{
  items = @(@{ productId = "d2719a12-66c8-4f5e-8c44-1eabed29ab31"; quantity = 2 })
  customerEmail = "buyer@example.com"
  demoPaymentResult = "SUCCESS"
} | ConvertTo-Json -Depth 5
$headers = @{ "Idempotency-Key" = "demo-order-success-001" }
$order = Invoke-RestMethod -Method Post -Uri "http://localhost:8080/api/v1/orders" -Headers $headers -ContentType "application/json" -Body $body
$order.id
Start-Sleep -Seconds 2
Invoke-RestMethod -Uri "http://localhost:8080/api/v1/orders/$($order.id)"
```

Ожидаемая последовательность статусов: `PENDING_PAYMENT` → `CONFIRMED`. Успешный платёж приводит к фиксации резерва в `inventory-service`. Остаток можно проверить только через Gateway:

```powershell
Invoke-RestMethod -Uri "http://localhost:8080/api/v1/stock/KB-100"
```

После подтверждения уведомление записывается в `notification-service` со статусом `SENT`:

```powershell
Invoke-RestMethod -Uri "http://localhost:8080/api/v1/notifications"
```

## Сценарий 2. Ошибка оплаты и компенсация (Saga)

PowerShell:

```powershell
$body = @{
  items = @(@{ productId = "d2719a12-66c8-4f5e-8c44-1eabed29ab31"; quantity = 2 })
  customerEmail = "buyer@example.com"
  demoPaymentResult = "FAILED"
} | ConvertTo-Json -Depth 5
$headers = @{ "Idempotency-Key" = "demo-order-failed-001" }
$failedOrder = Invoke-RestMethod -Method Post -Uri "http://localhost:8080/api/v1/orders" -Headers $headers -ContentType "application/json" -Body $body
$failedOrder.id
Start-Sleep -Seconds 2
Invoke-RestMethod -Uri "http://localhost:8080/api/v1/orders/$($failedOrder.id)"
Invoke-RestMethod -Uri "http://localhost:8080/api/v1/stock/KB-100"
```

Ожидается переход `PENDING_PAYMENT` → `CANCELLED`. `order-service` получает `payment.failed`, вызывает `inventory-service` для освобождения резерва и публикует `order.cancelled`. `notification-service` получает событие и записывает уведомление `ORDER_CANCELLED`. После компенсации остаток `KB-100` должен вернуться к значению, которое было до неуспешного заказа.

Поле `demoPaymentResult` — тестовый переключатель mock-провайдера; оно не является способом оплаты и не должно переноситься в реальную платёжную интеграцию. Для имитации callback платежного провайдера задана проверка заголовка `X-Provider-Signature`; локальное значение можно указать в `.env` через `PROVIDER_CALLBACK_SECRET`. Не добавляйте `.env` в Git.

## Проверка идемпотентности

Отправьте один и тот же запрос дважды с тем же `Idempotency-Key` и тем же телом. Должен вернуться тот же `orderId`, а повторное резервирование не выполняется. Если повторно использовать ключ с другим телом, сервис возвращает `409 Conflict`.

## Проверка единой модели ошибок

Отправьте запрос без `Idempotency-Key` или с некорректным телом. Сервис возвращает `application/problem+json` с полями `type`, `title`, `status`, `detail`, `traceId`.

## Какие взаимодействия реальные, а какие замоканы

| Взаимодействие | Реализация |
|---|---|
| Gateway → Catalog / Order / Notifications | Реальные HTTP-запросы внутри Docker-сети |
| Order → Catalog | Реальный синхронный REST-вызов |
| Order → Inventory | Реальный синхронный REST-вызов для резерва и компенсации |
| Order → Payment | Асинхронное событие `order.created` через mock broker |
| Payment → Order | Асинхронные события `payment.completed` / `payment.failed` через mock broker |
| Order → Notification | Асинхронные события `order.confirmed` / `order.cancelled` через mock broker |
| Payment Provider | Мок: `demoPaymentResult` детерминированно задаёт успех или отказ |
| SMTP | Мок: `notification-service` сохраняет результат `SENT`, реальное письмо не отправляется |
| RabbitMQ | Вместо него используется собственный in-memory HTTP broker. Он не сохраняет сообщения на диск и предназначен для демонстрации контракта/асинхронности, а не для production. |

## Логи

```powershell
docker compose logs -f order-service payment-service notification-service mock-broker
```

## Остановка

```powershell
docker compose down
```

## Фактические результаты демонстрации (05.12.2026)

Проверка выполнена на локальном Docker Desktop 4.101.0 / Docker Engine 29.10.1.

### Запуск инфраструктуры

Команда `docker compose up --build -d` успешно собрала 7 образов и запустила 7 контейнеров. Повторный `docker compose ps` показал состояние `Up (healthy)` для всех семи сервисов: API Gateway, catalog, inventory, order, payment, notification и mock broker.

Проверка `GET http://127.0.0.1:8080/health` вернула:

```json
{"status":"ok","service":"api-gateway"}
```

Запрос `GET /api/v1/products` вернул два товара. Для дальнейших сценариев использовался Keyboard (`KB-100`), `productId` равен `d2719a12-66c8-4f5e-8c44-1eabed29ab31`, цена — 2500 RUB за единицу. Начальный остаток в тестовом хранилище inventory-service — 10 единиц.

### Реальный результат сценария 1 — успешный заказ

- Ключ идемпотентности: `lab4-success-20261205-002`.
- ID заказа: `7d30ef40-d8b6-4643-91be-8df99ee2fb81`.
- Состав: 2 × `KB-100`.
- Сумма: 5000 RUB.
- Начальный ответ создания: `PENDING_PAYMENT`.
- Итоговая проверка после обработки события: `CONFIRMED`.
- Остаток `KB-100` после подтверждения: 8.
- Уведомление: `ORDER_CONFIRMED`, получатель `buyer@example.com`, статус `SENT`.

Время создания: `2026-12-05T03:11:27.953Z`; время подтверждения: `2026-12-05T03:11:28.213Z`.

### Реальный результат сценария 2 — отказ оплаты и Saga-компенсация

- Ключ идемпотентности: `lab4-failure-20261205-001`.
- ID заказа: `074d6583-776a-4d9c-afea-1d182f8143e0`.
- Состав: 2 × `KB-100`.
- Сумма: 5000 RUB.
- Начальный ответ создания: `PENDING_PAYMENT`.
- Итоговая проверка: `CANCELLED`.
- Остаток `KB-100` после компенсации: 8, то есть временный резерв был освобождён.
- Уведомление: `ORDER_CANCELLED`, получатель `buyer@example.com`, статус `SENT`.

Время создания: `2026-12-05T03:13:48.547Z`; время отмены: `2026-12-05T03:13:48.774Z`; уведомление зарегистрировано в `2026-12-05T03:13:48.887Z`.

### Фактическая проверка идемпотентности

После сценария отказа был повторно отправлен тот же запрос с тем же телом (`demoPaymentResult: FAILED`) и тем же `Idempotency-Key: lab4-failure-20261205-001`. Повторный ответ содержал тот же ID заказа `074d6583-776a-4d9c-afea-1d182f8143e0`, совпадающий с исходным `$failedOrder.id`. Значение остатка после повтора осталось `8`. Следовательно, повтор не создал второй заказ и не выполнил повторное резервирование.

В реализации также предусмотрен ответ `409 Conflict`, если тот же ключ повторно используется с другим телом запроса; это проверяется unit-тестом `order rejects reuse of an idempotency key with different data`.

### Результаты автоматических тестов

Команда `npm test` завершилась успешно:

| Набор | Успешно | Ошибок |
|---|---:|---:|
| Unit-тесты сервисов и инфраструктуры | 14 | 0 |
| Integration: Saga (успешный и неуспешный путь) | 1 | 0 |
| Integration: API Gateway health и каталог | 1 | 0 |
| Integration: идемпотентность и конфликт повторного ключа | 1 | 0 |
| **Всего** | **17** | **0** |

### Доказательства для отчёта

Рекомендуется приложить собственные снимки экрана PowerShell / Docker Desktop со следующими результатами:

1. `docker compose ps`, где все 7 контейнеров имеют состояние `healthy`.
2. Ответ API Gateway `/health` и список товаров.
3. Заказ `7d30ef40-d8b6-4643-91be-8df99ee2fb81` со статусом `CONFIRMED`.
4. Уведомление `ORDER_CONFIRMED` со статусом `SENT` и остаток `KB-100` = 8.
5. Заказ `074d6583-776a-4d9c-afea-1d182f8143e0` со статусом `CANCELLED`.
6. Уведомление `ORDER_CANCELLED` со статусом `SENT` и остаток `KB-100` = 8 после компенсации.
7. Повторный запрос с тем же `Idempotency-Key`, где ID повторного ответа совпадает с исходным.

Снимки экрана следует сохранить в `docs/images/lab4/` и добавить в отчёт, если преподаватель требует визуальные доказательства. Не вставляйте фиктивные скриншоты: приведённые выше ID и результаты получены из фактических ответов запущенной системы.
