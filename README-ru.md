# Лист ОРИТ — этап 1

Самостоятельный модуль (без связи с МИС). Сутки 12:00 → 11:00, кружки назначений, мониторинг по часам, отметки только добавляются.

- `npm test` — тесты логики (МАД, состояния кружка, перенос значений, граница суток, причина пропуска, вес).
- `npm run build` → `dist/`; `scripts/deploy-pages.sh` — публикация в gh-pages (токен из $GH_TOKEN).
- Скриншоты: `node ../shot-tools/shots.mjs` при запущенном `npx vite preview --port 4180`.

## Анализы по фото

Клетка «Анализы» → «Анализы по фото»: фото экрана или чека анализатора (или вставленный текст) → экран проверки → «Подтвердить».
Распознавание на устройстве: детектор строк PP-OCRv6 det small + PP-OCRv6 rec small (`onnxruntime-web`, WASM SIMD, Safari 16.4+),
модели в `public/ocr-paddle/` (~35 МБ, не в precache: кэшируются при первом использовании). Фото не сохраняется.
Без SIMD (старый Safari) остаётся «Вставить текст» (Live Text).

- Парсер: `src/core/lab.ts` (+ `lab.test.ts`). Бенч: фото в `lab-bench/photos/` (в git не идут), эталоны `lab-bench/truth.ts`, запуск `npm run lab:bench`.
- E2E в Chrome: `python3 ../shot-tools/e2e-lab.py <фото>` при запущенном `npx vite preview --port 4190`.
