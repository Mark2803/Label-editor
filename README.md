# Потребительские этикетки

Инструмент «Менеджмента» Чайного Мастера: https://tea-master-team.ru/management/consumer-labels/
Вход — из админки: «Менеджмент» → PIN → карточка «Потребительские этикетки».

**Как пользоваться.** Для каждого чая один раз: «+ Добавить чай» → PDF этикетки из Figma → вписать количества
(например `2, 6, 10, 15, 20`) → «Сохранить изменения». Для печати: отметить чаи галочками, выбрать дату фасовки,
«Применить — скачать архив». В архиве `Этикетки_ДД.ММ.ГГГГ.zip` — папка на каждый чай, в ней PDF на каждое количество.
Шаблон поменялся в Figma — «Заменить шаблон» в строке чая (количества остаются).

**Требования к шаблону.** Текстом (не картинкой): «Количество:» (или «Вес:», «Масса:», «Масса нетто:»), правее на той же
строке единица («шт.», «г»), и «Дата фасовки:». Количество 1–999. Две цифры в шаблоне «Шу» встают обычным размером, три —
мельче; чтобы три цифры были крупнее, раздвиньте место между «Количество:» и «шт.» в Figma.

Устройство — в `CLAUDE.md`.

## Первая выкладка на сервер

Все команды — в SSH-сессии под `root` (как войти — в CLAUDE.md репозитория TeaMarketV2).

1. Проверить, что порт свободен (должно быть пусто): `ss -ltn | grep 3430`
2. Код (папку в `/home/ivanc1539` создаёт root — так устроена Hestia):
   ```
   U="runuser -u ivanc1539 --"
   mkdir -p /home/ivanc1539/label-editor && chown ivanc1539:ivanc1539 /home/ivanc1539/label-editor
   $U git clone https://github.com/Mark2803/Label-editor.git /home/ivanc1539/label-editor
   ```
3. Настройки: адрес базы — тот же, что у сайта; ключ сессий — случайный:
   ```
   cd /home/ivanc1539/label-editor
   DB="$(grep -E '^DATABASE_URL=' /home/ivanc1539/tea-market-v2/backend/.env | cut -d= -f2- | tr -d '"')"
   printf 'DATABASE_URL="%s"\nSESSION_SECRET=%s\nPORT=3430\nHOST=127.0.0.1\n' "${DB%%\?*}" "$(openssl rand -hex 32)" > .env
   chmod 600 .env && chown ivanc1539:ivanc1539 .env && unset DB
   ```
4. Служба:
   ```
   cp deploy/consumer-labels.service /etc/systemd/system/
   systemctl daemon-reload && systemctl enable --now consumer-labels && sleep 2 && systemctl is-active consumer-labels
   curl -s http://127.0.0.1:3430/management/consumer-labels/api/me
   ```
   Ответ `{"data":{"authenticated":false}}` — всё хорошо.
5. nginx:
   ```
   cp deploy/nginx-consumer-labels.conf /home/ivanc1539/conf/web/tea-master-team.ru/nginx.ssl.conf_consumer-labels
   nginx -t && systemctl reload nginx
   sleep 3; curl -s https://tea-master-team.ru/management/consumer-labels/api/me; echo
   ```
   Ответ `{"data":{"authenticated":false}}`. Сразу после `reload` nginx ещё несколько секунд может отдавать страницу «Менеджмента» — поэтому пауза.
6. Карточка в админке появится после обычной выкладки TeaMarketV2 (ветка `рефакторинг`, backend: шаги 1–2 из её CLAUDE.md).
7. Проверка: админка → Менеджмент → PIN → «Потребительские этикетки» → «+ Добавить чай».

## Обновление

```
cd /home/ivanc1539/label-editor && runuser -u ivanc1539 -- git pull && systemctl restart consumer-labels
```
Откат: `runuser -u ivanc1539 -- git checkout ПРЕЖНИЙ_КОММИТ && systemctl restart consumer-labels`. Журнал: `journalctl -u consumer-labels -n 100`.
Шаблоны и преднастройки лежат в `/home/ivanc1539/label-editor/data/` (не в git, при обновлении не трогаются).

## Локально (для разработки)

`AUTH=off SESSION_SECRET=x PORT=3430 node server.js` → http://localhost:3430/management/consumer-labels/ . Тесты: `npm test`.
