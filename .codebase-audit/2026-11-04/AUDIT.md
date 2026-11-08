# Аудит кодовой базы — oxc-ts-docgen

Scope: весь репозиторий · Commit: a92bdff (docs-update) · Дата: 2026-11-04 · Depth: standard · Working tree: clean

## Assessment

| Вопрос                          | Ответ      | Основание                                                                               |
| ------------------------------- | ---------- | --------------------------------------------------------------------------------------- |
| Корректно реализует требования? | Partly     | Основные сценарии работают; подтверждены расхождения с контрактом (C-01…C-06)           |
| Излишне сложен?                 | Mostly yes | Три конвертера DocType, три копии раскрытия деклараций, фасады (X-01, X-02, X-03, H-01) |
| Архитектура адекватна?          | Mostly     | Границы пакетов разумны; глобальная диагностика и постфактум-зависимости (C-01, A-01)   |
| Легко понимать и менять?        | Partly     | Одни правила реализованы в нескольких местах по-разному (C-07, H-02)                    |

Ядро спроектировано разумно, но одни и те же правила продублированы в нескольких местах, и копии разошлись. Большинство багов именно отсюда.

## Findings

### Корректность

- **C-01 · P1 · Confirmed** — диагностика глобальна для проекта: `schema-build.ts:96`, `resolution-controller.ts:63,79,87` берут `resolver.getDiagnostics()` целиком; `project-schema-cache.ts:89` отдаёт устаревшие снапшоты; `transform.ts:232,361,616` вычисляет «новые» по индексу. Последствия: parse-error в несвязанном файле валит build каждого getDocs-модуля; устаревшие предупреждения; новые `module-resolution-failed` теряются. Fix: R2.
- **C-02 · P1 · Confirmed** — не-объектные semantic-алиасы (`ReturnType<typeof f>`→string, `keyof P`, `P["x"]`) получают `semanticFallbackUnavailable` (`semantic-property-resolver.ts:117`) → Vite отклоняет (`transform.ts:558`). Fix: R3.
- **C-03 · P1 · Confirmed** — `skipPropsFromExternalFiles` считает внешним любой файл, кроме корневого (`prop-filter.ts:32,49`), вопреки README:234. Fix: R4.
- **C-04 · P1 · Confirmed** — `extends A, B` с общим свойством даёт дубли (`heritage-builder.ts:84-243`, `entry-builder.ts:96`). Fix: R5.
- **C-05 · P1 · Confirmed** — declaration merging теряется (`parser.ts:178`). Fix: R6.
- **C-06 · P1 · Confirmed/Inferred** — пресеты игнорируют пользовательские `Node`, `Key`, `Ref`, `Context`… по имени (`ignored-types.ts:20`). Fix: R7.
- **C-07 · P1 · Probable** — display-алиасы `React.X → X` применяются только в semantic (`semantic-type-annotation.ts:206`). Fix: R8.
- **C-08 · P3 · Confirmed** — refresh индексирует файлы вне include/exclude (`docgen-project.ts:389`); правило дублируется в 3 местах. Fix: R9.
- **C-09 · P1 · Probable** — транзитивный heritage без свойств в итоговой схеме не попадает в зависимости (`schema-build.ts:100-137`). Fix: R10.

### Сложность и архитектура

- **X-01 · P2 · Confirmed** — `semantic-type-annotation.ts` (801 стр.) повторяет `type-builder.ts` на TS-AST. Spike: R14.
- **X-02 · P2 · Confirmed** — три копии раскрытия interface/alias: `entry-builder.ts:68-118`, `property-extractor.ts:226-299`, `heritage-builder.ts:163-242`. Fix: R5.
- **X-03 · P3 · Confirmed** — реэкспорт-фасад `property-extractor.ts:35-43`, лишний callback в heritage, два одинаковых лимита глубины. Fix: R12.
- **A-01 · P3 · Confirmed** — `recordEntry` восстанавливает зависимости обходом готовой схемы, вопреки AGENTS.md. Fix: R10.

### Гигиена и тесты

- **H-01 · P2 · Confirmed (Vite 8)** — `handleHotUpdate` не вызывается при наличии `hotUpdate` (vite 8.3.1 `node.js:25321`); test-only fallback virtual-id; pass-through методы `TypeRegistry`. Fix: R11.
- **H-02 · P4 · Confirmed** — ~70 лишних `export`, `generateDocsWithResolver` используется только тестами, дубли валидации в CLI, 3× `isRecord`, 2 правила дедупликации union. Fix: R13.
- **T-01 · P4 · Confirmed** — `architecture-contracts.test.ts:49-53` проверяет только наличие строки в файле. Fix: R10.
- Наблюдение: `AGENTS.md` исключён в `.gitignore`, правила не версионируются (решение владельца).

## Considered and rejected

- `oxc-walker` в devDependencies: намеренно бандлится (`tsdown.config.ts:15`).
- Двухпроходный scope tracker: штатный паттерн oxc-walker.
- Удалить TypeRegistry/ConsumerGraph: задокументированная граница адаптера.
- Убрать callback `extractPropertiesFromType`: реальный цикл.
- Sentinel `__unresolved` в static: видимая часть static-вывода.
- Удалить static-reference pass: эквивалентность не доказана (CHALLENGE_REVIEW CR-002).

## Coverage

| Область                    | Статус         | Как                                                          |
| -------------------------- | -------------- | ------------------------------------------------------------ |
| `packages/docgen/src`      | Analyzed       | 38/55 файлов целиком, `semantic-type-annotation.ts` частично |
| `packages/vite-plugin/src` | Analyzed       | 8/10                                                         |
| Тесты                      | Partial        | только grep; при аудите не запускались                       |
| playground                 | Partial        | main.tsx, doc-type-format.ts                                 |
| scripts, deep-dive         | Unexamined     | —                                                            |
| Vite 7 runtime             | Not assessable | установлен только 8.3.1                                      |

Команды аудита: git rev-parse/status, inventory.mjs, wc, чтение vite dist, node-скрипт поиска экспортов (stdin), git check-ignore. Записей не было: `git status` пустой до и после. tree_guard не запускался (plan mode).
