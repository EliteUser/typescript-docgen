# Роадмап

| #   | Пункт                                               | Findings         | Размер       |
| --- | --------------------------------------------------- | ---------------- | ------------ |
| R1  | Страховочные регрессионные тесты                    | C-01…C-09        | M            |
| R2  | Диагностика на уровне сборки                        | C-01             | M            |
| R3  | Успешный semantic для не-объектных типов            | C-02             | S            |
| R4  | Единый `isExternalPath`, фикс фильтра               | C-03             | S            |
| R5  | Единое раскрытие деклараций + дедупликация heritage | X-02, C-04       | M            |
| R6  | Declaration merging                                 | C-05             | S            |
| R7  | Пресеты с учётом происхождения                      | C-06             | M            |
| R8  | Display-алиасы в одном пост-проходе                 | C-07             | S            |
| R9  | Единый предикат исходника проекта                   | C-08             | S            |
| R10 | Запись зависимостей при резолве                     | C-09, A-01, T-01 | M            |
| R11 | Чистка Vite-адаптера                                | H-01             | S            |
| R12 | Builders без фасадов                                | X-03             | S            |
| R13 | Гигиена                                             | H-02             | S            |
| R14 | Spike замены semantic-type-annotation               | X-01             | L (go/no-go) |
| R15 | Синхронизация документации                          | —                | S            |

Каждый пункт проверяется сначала узким `pnpm exec vitest run <file>`, затем `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`; после правок горячих путей — `pnpm perf:check`.

## Статус выполнения (2026-11-04)

| #     | Статус       | Примечание                                                                                                                                                                                                                                                                             |
| ----- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1    | Готово       | Регрессии в `api.test.ts`, `project-schema-cache.test.ts`, `transform.test.ts`                                                                                                                                                                                                         |
| R2    | Готово       | `TypeResolver.collect()` скоупит файлы и диагностику на сборку; `ProjectSchemaCache.getDiagnostics` удалён                                                                                                                                                                             |
| R3    | Готово       | Не-объектный semantic-результат → `semanticFallbackSucceeded`, `properties: []`                                                                                                                                                                                                        |
| R4    | Готово       | `isExternalPath` в `utils/path-utils.ts`                                                                                                                                                                                                                                               |
| R5/R6 | Готово       | `expandDeclaration` в `property-extractor.ts`; heritage дедуплицирует first-wins; merging интерфейсов в `parser.ts`                                                                                                                                                                    |
| R7    | Готово       | **Меняет видимое поведение**: `DEFAULT_CONFIG.ignoreTypes = []`, проектный `type ReactNode` теперь документируется. Тесты `presets.test.ts` и playground-style в `transform.test.ts` переписаны под новый контракт                                                                     |
| R8    | Готово       | Display-алиасы в `annotateReference`                                                                                                                                                                                                                                                   |
| R9    | Готово       | `isProjectSourceFile` / `matchesProjectGlobs`                                                                                                                                                                                                                                          |
| R10   | Частично     | C-09 закрыт через `collect()`; `recordEntry` оставлен (типовые рёбра `targetName`/`propertyName`, эквивалентность не доказана); пустой контракт-тест удалён                                                                                                                            |
| R11   | Готово       | `handleHotUpdate` удалён (Vite 7.0.0 `hmr.ts` тоже `if (plugin.hotUpdate) … else if`); формат virtual-id в `transform-writer.ts`; `TypeRegistry.importResolver` вместо 4 pass-through                                                                                                  |
| R12   | Готово       | Фасад реэкспортов убран; `MAX_EXTRACTION_DEPTH`                                                                                                                                                                                                                                        |
| R13   | Готово       | `generateDocsWithResolver` удалён; один `isRecord`; 84 лишних `export`. **Оставлено**: CLI-валидация `--max-depth`/`--external-types` (флаговые сообщения и `[invalid-arguments]`), два правила дедупликации union (semantic-слияние намеренно игнорирует `source/target/description`) |
| R14   | No-go (Keep) | Прототип не делался: `semantic-type-annotation.ts` опирается на checker (`buildIndexedAccessPropertyAnnotation`) и гейт `containsReferenceType`, которых нет у `buildDocType`; эквивалентность без смены ожиданий недостижима. Рассинхрон C-07 устранён в R8                           |
| R15   | Готово       | README, README vite-плагина, `docs/architecture-deep-dive.md`                                                                                                                                                                                                                          |

## Упрощение кодовой базы (2026-11-05)

После роадмапа выполнен отдельный проход упрощения (план T1–T3, R1–R7): тесты переведены на публичные границы, мелкие модули слиты внутри своих каталогов, CLI переведён на `util.parseArgs`, virtual-id отслеживаются через `ConsumerGraph`, bench/perf используют одну фикстуру. `expandDeclaration` теперь живёт в `heritage-builder.ts` (не в `property-extractor.ts`, как сказано в R5/R6), union-слияние — в `model/doc-type-utils.ts`.

## Сознательно не рекомендуется

- Переписывать ядро или вводить DI/фреймворк: границы уже адекватны.
- Менять формат `DocSchema` (включая `__unresolved` в static).
