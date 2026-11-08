# Архитектура — oxc-ts-docgen (docs-update@a92bdff, 2026-11-04)

## Назначение

Генерация JSON-совместимого `DocSchema` для явно запрошенных TypeScript-типов (`getDocs<T>()`, `getDocs({path, symbol})`, batch). Не генератор сайтов. Два публикуемых пакета (`@synthfall/oxc-ts-docgen`, `@synthfall/oxc-ts-docgen-vite`) + приватный playground. [Documented: README, docs/architecture.md]

## Карта

```
Vite source → scanner (oxc-walker scopes) → transform plan → TypeRegistry(+ConsumerGraph) → DocgenProject
DocgenProject = TypeResolver(parser cache, ModuleResolver/oxc-resolver, TS LanguageService per tsconfig)
              + ProjectTypeIndex(fast-glob) + ProjectSchemaCache + ProjectDependencyIndex(5× DependencyGraph)
buildDocSchema → resolveDocEntry → static builders (entry/property/heritage/utility/type-builder)
                                  ↘ hybrid: semantic (checker → semantic-doc-type-builder, TS-AST → semantic-type-annotation)
               → attachRelatedToSchema (related BFS + reference annotation + recorder.recordEntry)
CLI → generateDocsResultWithResolver → buildDocSchema;   playground → getDocs([...]) batch
```

## Модули

| Модуль                | Ответственность                              | Замечания                                             |
| --------------------- | -------------------------------------------- | ----------------------------------------------------- |
| `docgen/src/public`   | API, config, presets                         | пресеты вливаются в `config.ignoreTypes` (AUDIT C-06) |
| `docgen/src/project`  | DocgenProject, индекс, кеш, зависимости      | кеш хранит снапшоты диагностик (C-01)                 |
| `docgen/src/resolver` | парсер, module resolver, related, annotation |                                                       |
| `docgen/src/builders` | static-построение                            | 3 копии раскрытия деклараций (X-02)                   |
| `docgen/src/semantic` | TS LanguageService fallback                  | второй конвертер синтаксиса (X-01)                    |
| `vite-plugin/src`     | scanner, transform, registry, HMR            | test-only ветки, мёртвый hook (H-01)                  |

## Ключевые потоки

- Transform: `plugin.ts:120` → `transform.ts:203` → `type-source-resolver.ts:116` → `TypeRegistry.getSchemaBuildResult` → `DocgenProject.getSchemaBuildResult` → `ProjectSchemaCache.ensureSchema` → `buildDocSchema`.
- HMR: `plugin.ts:216 hotUpdate` → `TypeRegistry.invalidateFile` → `DocgenProject.refreshFile` → `ProjectDependencyIndex.collectAffected`.

## Сквозные механизмы

| Concern            | Механизм                                                                  | Консистентно?    |
| ------------------ | ------------------------------------------------------------------------- | ---------------- |
| Диагностика        | глобальные Map в резолвере + снапшоты в кеше + индексный diff в transform | Нет (C-01)       |
| Зависимости        | частично при резолве, частично обходом готовой схемы                      | Нет (A-01, C-09) |
| «Внешний путь»     | 3 реализации `/node_modules/` + отдельное правило в prop-filter           | Нет (C-03)       |
| Нормализация типов | static и semantic с разными алиасами                                      | Нет (C-07)       |
