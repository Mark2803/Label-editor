# Потребительские этикетки — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** инструмент «Менеджмента», который по сохранённым преднастройкам (шаблон PDF + количества) и выбранной дате выдаёт ZIP с готовыми потребительскими этикетками для отмеченных чаёв.

**Architecture:** Node 22 без зависимостей (`node:http`) хранит шаблоны и преднастройки в `data/` и пускает только по токену «Менеджмента». Вся работа с PDF — в браузере: `core.js` находит поля в потоке содержимого шаблона Figma и рисует цифры векторными контурами ABeeZee через pdf-lib; `zip.js` собирает архив. `core.js`/`zip.js` — ES-модули без DOM, их же гоняют тесты в Node.

**Tech Stack:** Node 22 (`node:test`), pdf-lib 1.17.1 (`lib/pdf-lib.min.js`, UMD, копия из `/opt/npm-tools/node_modules/pdf-lib/dist/`), fontTools (только в инструменте генерации глифов), psql на сервере.

**Spec:** `docs/superpowers/specs/2026-12-06-consumer-labels-design.md`

## Global Constraints

- Репозиторий `Mark2803/Label-editor`, ветка `main`; сервер: папка `/home/ivanc1539/label-editor`, порт **3430**, служба `consumer-labels`, nginx-файл `nginx.ssl.conf_consumer-labels`, адрес `/management/consumer-labels/`.
- В `package.json` нет `dependencies`; `npm test` = `node --test tests/`.
- Все тексты интерфейса и ошибок — по-русски, понятно не программисту. Ответ об ошибке API: `{ "error": { "code", "message" } }`.
- Дата в этикетке и именах: `ДД.ММ.ГГГГ`. Шрифт вставки ABeeZee Regular (unitsPerEm 1000, цифры 600, точка 300, пробел 300), цвет чёрный, размер = размер найденного текста шаблона.
- Количество — целое 1…999 (решение Марка: могут быть граммы); единица — слово после подписи в шаблоне; уменьшение шрифта до 6, меньше — ошибка `QTY_DOES_NOT_FIT`.
- Имена в архиве: `Этикетки_ДД.ММ.ГГГГ.zip` → `<Чай>/<Чай>_<N>шт_<ДД.ММ.ГГГГ>.pdf`.
- `.env`, `data/` — не в git. Ключей и адреса сервера в репозитории нет (он публичный).
- Страница на всю ширину окна, без `max-width` (решение Марка для всех инструментов).

## Review Focus

1. Шаблон, где нет «шт.» / «фасовки:» или слово разбито на два куска текста → понятная ошибка у этого чая, архив не собирается, а не этикетка с пустым полем. (Task 2: тесты `missing field`, `word split across runs`.)
2. Количество вне 1…99 или узкий промежуток в другом шаблоне → понятная ошибка/уменьшение, без наезда на «шт.». (Task 3: `narrow gap shrinks`, `too narrow rejects`; Task 7: ввод «100» → ошибка у чая.)
3. Название чая со знаками `/ \ : * ? " < > |` или два чая с одним названием → безопасные имена, второй получает « (2)». (Task 4: `safeName`, `uniqueNames`.)
4. Две вкладки сохраняют преднастройки → вторая получает 409, ничего не перезаписано, страница предлагает обновить. (Task 5: `PUT stale version → 409`.)
5. Сессия истекла посреди работы → 401 и «Откройте инструмент заново из Менеджмента», несохранённое на странице не пропадает. (Task 6: `401 keeps dirty state` — ручная проверка в Task 8.)

---

### Task 1: Каркас и контуры цифр ABeeZee

**Files:**
- Create: `package.json`, `.gitignore` (`node_modules/ .env data/`), `lib/pdf-lib.min.js` (копия 1.17.1), `fonts/OFL.txt` (из google/fonts `ofl/abeezee`)
- Create: `tools/make-glyphs.py`, `glyphs.js` (сгенерированный)
- Test: `tests/glyphs.test.js`

**Interfaces:**
- Produces: `glyphs.js` — `export const GLYPHS = { unitsPerEm: 1000, chars: { "0": { advance: 600, path: "M… Z" }, …, ".": {…}, " ": { advance: 300, path: "" } } }`; `path` — SVG-путь в единицах шрифта с **инвертированной Y** (y_svg = −y_font), чтобы `page.drawSvgPath(path, { x, y: baseline, scale: size/1000 })` рисовал на базовой линии.
- Produces: `tests/helpers.js` — `loadPdfLib(): PDFLib` (через `createRequire` грузит `lib/pdf-lib.min.js`).

- [ ] **Step 1:** тест `glyphs.test.js`: у `GLYPHS.chars` ровно ключи `0-9`, `.`, ` `; advance цифр 600, точки 300; у цифр непустой `path`, начинается с `M`.
- [ ] **Step 2:** `npm test` → FAIL (нет `glyphs.js`).
- [ ] **Step 3:** `tools/make-glyphs.py <ttf> <out.js>`: fontTools `SVGPathPen` + `TransformPen` (масштаб 1, −1), пишет `glyphs.js` с комментарием «сгенерировано из ABeeZee-Regular.ttf, OFL». Запустить на `/home/claude/google/fonts/ofl/abeezee/ABeeZee-Regular.ttf`.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** commit `feat: каркас, pdf-lib и контуры цифр ABeeZee`.

### Task 2: Поиск полей в шаблоне (`core.js` — `locateFields`)

**Files:**
- Create: `core.js`, `tests/fixtures/shu.pdf` (шаблон Марка), `tests/core-locate.test.js`

**Interfaces:**
- Produces: `export async function locateFields(PDFLib, bytes: Uint8Array): Promise<Fields>` где
  `Fields = { pageIndex, size, qtyLeft, qtyRight, qtyBaseline, dateX, dateBaseline }` (координаты страницы в пт).
- Produces: `export class LabelError extends Error { code: string }`; коды `FIELD_NOT_FOUND` (message: «В шаблоне не нашлось «Количество: … шт.»» / «…«Дата фасовки:»»), `BAD_PDF`.
- Produces (внутр., экспорт для тестов): `extractWords(PDFLib, bytes) → Array<{ text, x0, x1, baseline, size, pageIndex }>`.

Подход (алгоритм не очевиден из сигнатуры): по каждой странице раскодировать `Contents` (`PDFLib.decodePDFRawStream`, массив потоков — склеить), пройти токенайзером операторы `q Q cm BT ET Tm Td TD T* Tf Tc Tw TL Tj TJ ' "` с матрицей CTM×Tm; для шрифтов из `Resources/Font` взять `Widths`/`FirstChar`/`FontMatrix` (Type 3; для остальных шрифтов — ширины из `Widths` /1000) и карту `ToUnicode` (`bfchar` и `bfrange`). Каждый глиф → символ + x начала/конца; соседние символы одной строки (та же baseline ±0.5, зазор < 0.3·size) склеиваются в слова, пробел разрывает слово. Поля: `qtyLeft` = x1 слова `Количество:`, `qtyRight` = x0 первого справа на той же строке слова `шт.`/`шт`, `dateX` = x1 слова `фасовки:` + advance пробела (300/1000·size), `size` — размер найденного текста (у «Шу» 11).

- [ ] **Step 1:** тесты:
  - `finds fields on Шу`: `size` ≈ 11 (±0.01); `qtyLeft` ≈ 72.6, `qtyRight` ≈ 85.8, `dateX` ≈ 187.9 + 3.3 (±0.3); `qtyBaseline === dateBaseline`; baseline ≈ 449 − 297 − 9 (±1.5; сверить с pdftotext -bbox и записать точное).
  - `missing field`: тот же PDF, где в `ToUnicode` код буквы «ш» переназначен на «щ» (подмена байтов потока CMap в тесте) → `LabelError` с `FIELD_NOT_FOUND`.
  - `word split across runs`: синтетический PDF (pdf-lib, шрифт Helvetica, строки «Kolichestvo» не подходят — поэтому проверять на `extractWords`): два `TJ`-куска «Колич» + «ество:» на одной baseline без зазора склеиваются в одно слово — собрать поток вручную через `PDFLib.PDFContentStream` с Type 3-шрифтом из `shu.pdf` (переиспользовать его `/F1`).
  - `bad pdf`: `Uint8Array([1,2,3])` → `LabelError` `BAD_PDF`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** реализовать `extractWords`, `locateFields`, `LabelError` в `core.js`.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** commit `feat: поиск полей количества и даты в шаблоне`.

### Task 3: Вставка количества и даты (`core.js` — `stampLabel`)

**Files:**
- Modify: `core.js`
- Test: `tests/core-stamp.test.js`

**Interfaces:**
- Consumes: `locateFields`, `GLYPHS`.
- Produces: `export async function stampLabel(PDFLib, templateBytes: Uint8Array, fields: Fields, { quantity: number, date: string /* ДД.ММ.ГГГГ */ }): Promise<Uint8Array>`
- Produces: `export function fitQuantity(fields: Fields, quantity: number): { size, x }` — бросает `LabelError('QTY_DOES_NOT_FIT', «Число N не помещается между «Количество:» и «шт.» — раздвиньте место в шаблоне»)`; `export function formatDate(iso: 'YYYY-MM-DD'): string`.

Правило размещения: ширина = цифры·0.6·size; доступно = (qtyRight − qtyLeft) − 2·0.3; если не влезает — size = доступно/(цифры·0.6), меньше 6 → ошибка; x = по центру промежутка. Дата — от `dateX` размером `fields.size`. Рисование: для каждого символа `page.drawSvgPath(path, { x, y: baseline, scale: size/1000, color: rgb(0,0,0), borderWidth: 0 })`, x += advance·size/1000. Остальное содержимое шаблона не трогать (только добавлять поверх).

- [ ] **Step 1:** тесты:
  - `formatDate('2026-12-06') === '06.12.2026'`.
  - `fitQuantity` на полях «Шу»: 20 и 99 → size 11, x по центру (±0.1); `narrow gap shrinks` (поля с промежутком 10 пт, 99) → 6 ≤ size < 11; `too narrow rejects` (промежуток 6 пт) → `QTY_DOES_NOT_FIT`; количество 0 или 100 → `LabelError('BAD_QTY')`.
  - `stamp round-trip`: `stampLabel(shu, 20, '06.12.2026')` → результат грузится `PDFLib.PDFDocument.load`, 1 страница того же размера (283×449), байтов больше исходного; `extractWords` исходного текста не изменился (те же слова).
  - Визуально (не авто): сохранить `tests/out/shu-20.pdf`, `pdftoppm -r 150` и посмотреть глазами: «20» между «Количество:» и «шт.», дата после «фасовки:», та же высота цифр, что в «24мес.».
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** реализовать в `core.js`.
- [ ] **Step 4:** `npm test` → PASS; визуальная проверка сделана.
- [ ] **Step 5:** commit `feat: вставка количества и даты шрифтом ABeeZee`.

### Task 4: ZIP и имена файлов (`zip.js`)

**Files:**
- Create: `zip.js`
- Test: `tests/zip.test.js`

**Interfaces:**
- Produces: `export function makeZip(files: Array<{ name: string, data: Uint8Array }>): Uint8Array` — без сжатия (method 0), CRC-32, флаг UTF-8 (бит 11), дата файлов = сейчас.
- Produces: `export function safeName(s: string): string` — убирает `/ \ : * ? " < > |` и управляющие символы, обрезает пробелы и точки по краям, пустое → «Без названия»; `export function uniqueNames(names: string[]): string[]` — повтор → « (2)», « (3)».
- Produces: `export function labelFileName(tea: string, qty: number, date: string): string` → `${tea}/${tea}_${qty}шт_${date}.pdf`.

- [ ] **Step 1:** тесты: `makeZip` двух файлов с кириллицей в именах (`Шу пуэр/Шу пуэр_2шт_06.12.2026.pdf`) → `unzip -l` (через `child_process`, `unzip` есть в системе) показывает оба имени без искажений, `unzip -p` возвращает те же байты; `safeName('Шу/пуэр: "лучший"')` → `Шупуэр лучший`; `uniqueNames(['Шу','Шу','Габа'])` → `['Шу','Шу (2)','Габа']`.
- [ ] **Step 2:** FAIL. **Step 3:** реализовать. **Step 4:** PASS.
- [ ] **Step 5:** commit `feat: сборка ZIP и безопасные имена`.

### Task 5: Хранилище и API шаблонов/преднастроек (`store.js`, `server.js`)

**Files:**
- Create: `store.js`, `server.js`, `.env.example`
- Test: `tests/server.test.js`

**Interfaces:**
- Produces: `createStore(dataDir) → { listPresets(): {version, presets}, savePresets(baseVersion, presets) /* 409 при расхождении */, addTemplate(name, bytes) → {id, name, size}, readTemplate(id) → Buffer|null, deleteTemplate(id) /* 409 если используется */, gcTemplates(maxAgeMs = 3600_000) }`.
  Файлы: `data/presets.json` `{ version: number, presets: [{ id, name, templateId, templateName, quantities: number[] }] }`, `data/templates/<id>.pdf`; запись через временный файл + `rename`; id = `t_`/`p_` + 12 hex.
- Produces: `createServer({ store, auth, base = '/management/consumer-labels' }) → http.Server`, `start()` при запуске файла (`PORT` по умолчанию 3430, `HOST` 127.0.0.1, `DATA_DIR` ./data).
- API (все под `${base}/api`, кроме `/me` и `/login` — только с сессией, иначе 401 `NO_SESSION` «Откройте инструмент заново из Менеджмента»):
  `GET /me` → `{ authenticated }`; `POST /login {token}`; `GET /presets`; `PUT /presets {baseVersion, presets}` → `{version}` / 409 `STALE` «Преднастройки уже изменены в другой вкладке — обновите страницу»; `POST /templates` (тело `application/pdf`, заголовок `X-File-Name` в `encodeURIComponent`, ≤10 МБ, начинается с `%PDF`, иначе 400 `NOT_PDF`/413 `TOO_BIG`) → `{id,name,size}`; `GET /templates/:id` → PDF; `DELETE /templates/:id`.
  Статика: только `index.html, app.js, core.js, zip.js, glyphs.js, style.css, lib/pdf-lib.min.js` (`/` → `index.html`), `Cache-Control: no-cache`.
  Валидация `presets`: name 1–100 символов, `quantities` — до 30 целых 1…999, `templateId` существует.
  `PUT /presets` после записи вызывает `gcTemplates`.

- [ ] **Step 1:** тесты с поддельным `auth` (всегда «вошёл») на временной папке: загрузка PDF → чтение тех же байтов; не-PDF → 400; `PUT` с верной версией → version+1; `PUT stale version → 409` и файл не изменился; удаление используемого шаблона → 409; без сессии `/presets` → 401; запрос файла вне списка (`/../server.js`, `/.env`) → 404.
- [ ] **Step 2:** FAIL. **Step 3:** реализовать. **Step 4:** PASS.
- [ ] **Step 5:** commit `feat: сервер, хранение шаблонов и преднастроек`.

### Task 6: Вход по токену «Менеджмента» (`auth.js`)

**Files:**
- Create: `auth.js`
- Modify: `server.js` (подключить настоящий `auth` при запуске)
- Test: `tests/auth.test.js`

**Interfaces:**
- Produces: `createAuth({ secret, checkToken, now = Date.now }) → { login(token) → { cookie } | null, sessionOk(req) → boolean }`.
  `checkToken(token) → Promise<Date|null>` (срок токена); боевой — `psqlCheckToken(databaseUrl)`: токен `^[A-Za-z0-9_-]{20,100}$`, sha256 hex, `psql <DATABASE_URL без ?…> -tA -c "SELECT expires_at FROM management_access_tokens WHERE token_hash='<hex>' AND expires_at > now()"` через `execFile`.
  Cookie `cl_session` = `<expiresMs>.<hmac-sha256>`, `Path=/management/consumer-labels/; HttpOnly; Secure; SameSite=Strict`, срок = min(12 ч, срок токена).
  Запуск: нет `SESSION_SECRET` или (`DATABASE_URL` пуст и `AUTH` ≠ `off`) → сервер не стартует с понятной строкой в журнале. `AUTH=off` — только для локальной разработки.

- [ ] **Step 1:** тесты: верный токен → cookie, `sessionOk` true; подделанная подпись → false; через 12 ч (+1 мс, подмена `now`) → false; токен, истекающий через 10 мин → сессия истекает через 10 мин; неверный формат токена → `checkToken` не вызывается.
- [ ] **Step 2:** FAIL. **Step 3:** реализовать. **Step 4:** PASS.
- [ ] **Step 5:** commit `feat: вход по токену Менеджмента`.

### Task 7: Страница (`index.html`, `style.css`, `app.js`)

**Files:**
- Create: `index.html`, `style.css`, `app.js`

**Interfaces:**
- Consumes: API Task 5–6; `locateFields`, `stampLabel`, `fitQuantity`, `formatDate`, `LabelError` (Task 2–3); `makeZip`, `safeName`, `uniqueNames`, `labelFileName` (Task 4). pdf-lib — глобальный `PDFLib` из `<script src="lib/pdf-lib.min.js">`, `app.js` — `type="module"`.

Поведение (из спеки и уточнения Марка):
- При открытии: взять токен из `#t=…`, `POST /login`, убрать `#…` из адреса; нет сессии → экран «Доступ закрыт. Откройте инструмент из админки → Менеджмент».
- Верх: «Потребительские этикетки», дата (`<input type=date>`, сегодня), «Выбрать все», «Снять все», **«Применить — скачать архив»**, строка состояния.
- Таблица чаёв: ☐ | Название (поле) | Шаблон (имя файла, «Заменить шаблон») | Количества (поле «2, 6, 10, 15, 20») | Проверка (✓ или красный текст ошибки `locateFields`/`fitQuantity` для каждого количества) | «Посмотреть» | «Удалить» (с подтверждением).
- «Добавить чай» → выбор PDF → `POST /templates` → новая строка, название = имя файла без `.pdf`.
- Изменения копятся; кнопка «Сохранить изменения» активна, когда есть несохранённое; уход со страницы с несохранённым → предупреждение браузера. 409 → сообщение и кнопка «Обновить» (несохранённое не терять молча). 401 → «Откройте инструмент заново из Менеджмента», данные на странице остаются.
- Галочки — в `localStorage` (`consumer-labels:checked` → массив id, обёрнуто в try/catch).
- «Применить»: если нет отмеченных / у отмеченного ошибка / пустые количества → не собирать, показать, у кого что. Иначе для каждого отмеченного × количества `stampLabel` → `makeZip` → скачивание `Этикетки_<дата>.zip`; прогресс «Готово 12 из 40».
- «Посмотреть» → первая этикетка с первым количеством и выбранной датой в новой вкладке (blob URL).

- [ ] **Step 1:** реализовать.
- [ ] **Step 2:** локально `AUTH=off SESSION_SECRET=x DATA_DIR=/tmp/cl node server.js`, открыть `http://localhost:3430/management/consumer-labels/` во встроенном браузере (или Playwright в рабочей среде, если браузера нет): добавить «Шу» с количествами `2, 6, 10, 15, 20, 100`, сохранить, перезагрузить — всё на месте; «Применить» → ZIP: 6 файлов в папке «Шу», каждый открывается, количество и дата на месте (картинка одной страницы глазами).
- [ ] **Step 3:** проверить вторую вкладку → 409; удалить `data/…/session`/подменить cookie → 401 без потери введённого.
- [ ] **Step 4:** commit `feat: страница потребительских этикеток`.

### Task 8: Выкладка, документы и карточка в админке

**Files:**
- Create: `deploy/consumer-labels.service` (User=ivanc1539, WorkingDirectory=/home/ivanc1539/label-editor, `ExecStart=/usr/bin/node --env-file=.env server.js`, Restart=always), `deploy/nginx-consumer-labels.conf` (`location ^~ /management/consumer-labels/ { proxy_pass http://127.0.0.1:3430; client_max_body_size 12m; X-Robots-Tag noindex }`), `README.md` (первая выкладка под root по образцу PDF-Editor: папку создаёт root + `chown`, `.env` с `DATABASE_URL` из `tea-market-v2/backend/.env` без `?…` и `SESSION_SECRET` из `openssl rand -hex 32`, `chmod 600`, проверка `ss -ltn | grep 3430`, служба, nginx, проверка `curl -s http://127.0.0.1:3430/management/consumer-labels/api/me`; обновление `runuser -u ivanc1539 -- git pull && systemctl restart consumer-labels`), `CLAUDE.md` (устройство, решения Марка из спеки).
- Modify (репозиторий TeaMarketV2, ветка `рефакторинг`): `backend/src/modules/moderator/management/management.routes.ts` — карточка после «Антивор»: `{ id: "consumer-labels", title: "Потребительские этикетки", description: "Шаблоны этикеток чая: количество в упаковке и дата фасовки — архив PDF для отмеченных чаёв в один клик.", url: "/management/consumer-labels/" }`; `CLAUDE.md` — абзац об инструменте в разделе «Менеджмент».

- [ ] **Step 1:** написать файлы; в TeaMarketV2 `cd backend && npm run typecheck` (если зависимости не ставятся без сети — проверить синтаксис правки чтением и сказать Марку, что typecheck выполнится при выкладке).
- [ ] **Step 2:** `npm test` в Label-editor → всё PASS.
- [ ] **Step 3:** commit в Label-editor `docs: выкладка и описание`, push `main`; commit в TeaMarketV2 `feat(management): карточка «Потребительские этикетки»`, push `рефакторинг`.
