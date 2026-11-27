# Лабораторная работа №5. Реализация CI/CD

## 1. Выбранная платформа

Используется GitHub Actions, поскольку исходный проект размещён в GitHub, а workflow хранится непосредственно в репозитории в `.github/workflows/ci-cd.yml`.

Для контейнерных образов используется GitHub Container Registry (GHCR). Авторизация выполняется встроенным токеном `GITHUB_TOKEN`; отдельный пароль или Personal Access Token в исходный код не добавляется.

## 2. Сервисы в CI

| Сервис | Каталог | Порт по умолчанию | Проверки |
|---|---|---:|---|
| catalog-service | `services/catalog-service` | 3001 | Сборка, unit-тесты, Docker build |
| inventory-service | `services/inventory-service` | 3002 | Сборка, unit-тесты, Docker build |
| order-service | `services/order-service` | 3003 | Сборка, unit-тесты, Docker build |

Каждый сервис имеет собственные `package.json`, `package-lock.json`, `Dockerfile`, исходный код и тесты. Используются встроенные возможности Node.js, поэтому внешние npm-зависимости не требуются.

## 3. Этапы пайплайна

1. **Checkout** — получение исходного кода.
2. **Install** — `npm ci` для воспроизводимой установки зависимостей.
3. **Build** — `npm run build`; исходные файлы сервиса копируются в `dist/` после проверки обязательных файлов.
4. **Test** — `npm test`; запускаются unit-тесты встроенным Node.js Test Runner.
5. **Docker build** — сборка отдельного Docker-образа каждого сервиса.
6. **CD / Publish** — после успешного CI при push в `main` образ `catalog-service` публикуется в GHCR с тегами `latest` и SHA коммита.

Для Pull Request выполняются CI-проверки, но публикация образа не запускается.

## 4. Локальная проверка

Требуется Node.js 24 или новее и Docker.

Для каждого сервиса можно выполнить команды из его каталога. Например:

```bash
cd services/catalog-service
npm ci
npm run build
npm test
docker build -t catalog-service:local .
```

Аналогично проверьте `inventory-service` и `order-service`.

Для локального запуска откройте отдельные терминалы:

```bash
cd services/catalog-service && npm start
cd services/inventory-service && npm start
cd services/order-service && npm start
```

Порты по умолчанию: 3001, 3002 и 3003. Проверка доступности:

```bash
curl http://localhost:3001/health
curl http://localhost:3002/health
curl http://localhost:3003/health
```

`order-service` обращается к `catalog-service` и `inventory-service` по адресам `CATALOG_SERVICE_URL` и `INVENTORY_SERVICE_URL`. Если переменные не заданы, используются `http://localhost:3001` и `http://localhost:3002`.

## 5. Запуск GitHub Actions

1. Сохраните изменения и отправьте их в ветку `main`.
2. Откройте вкладку **Actions** репозитория.
3. Выберите workflow **Node.js CI/CD** и откройте последний запуск.
4. Проверьте, что матрица CI завершилась успешно для трёх сервисов.
5. После push в `main` проверьте job **Publish catalog-service image to GHCR**.
6. Опубликованный образ можно найти в разделе Packages репозитория/профиля. Имя образа: `ghcr.io/<owner>/<repository>-catalog`.

В workflow заданы минимальные разрешения `contents: read` и `packages: write`. Для публикации используется `secrets.GITHUB_TOKEN`, который GitHub предоставляет во время выполнения workflow. Секреты и токены не хранятся в файлах проекта.

Чтобы получить локально опубликованный образ, используйте:

```bash
docker pull ghcr.io/<owner>/<repository>-catalog:latest
docker run --rm -p 3001:3001 ghcr.io/<owner>/<repository>-catalog:latest
```

Замените `<owner>` и `<repository>` на имя владельца и репозитория GitHub. Если пакет GHCR имеет приватную видимость, для скачивания потребуется авторизация в GHCR с учётной записью, имеющей доступ.

## 6. Демонстрация обработки ошибки

Для демонстрации неуспешного прогона можно временно изменить ожидаемое значение в одном из тестов, отправить изменение в отдельную ветку и создать Pull Request. Шаг **Run unit tests** завершится ошибкой, а последующие шаги этого job не выполнятся. После демонстрации верните тест в исходное состояние и отправьте исправление.

Не оставляйте намеренно сломанный тест в `main`.

## 7. Границы текущей реализации

Этот этап добавляет минимальную исполняемую основу трёх сервисов для проверки CI/CD. Данные хранятся в памяти процесса; после перезапуска они сбрасываются. Аутентификация Keycloak, RabbitMQ, платёжный провайдер, постоянные базы данных, полноценный API Gateway и полная сага относятся к дальнейшей реализации микросервисов в лабораторной работе №4 и здесь не заявляются как реализованные.
