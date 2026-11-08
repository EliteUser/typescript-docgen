# Инвентарь упрощений

| ID        | Что уходит                                                                   | Действие                       | Размер                 | Цена                              | Prio |
| --------- | ---------------------------------------------------------------------------- | ------------------------------ | ---------------------- | --------------------------------- | ---- |
| X-02      | 3 копии раскрытия деклараций                                                 | consolidate                    | −~120 строк, 3→1 место | риск регрессий generics; тесты R1 | P2   |
| X-01      | `semantic-type-annotation.ts` (801 стр.)                                     | replace with `buildDocType`    | −~700 строк            | spike, go/no-go                   | P2   |
| H-01      | `handleHotUpdate`, fallback virtual-id, index allocator, 4 pass-through      | remove/inline                  | −~80 строк             | проверить Vite 7                  | P2   |
| C-01      | индексный diff диагностик, `ProjectSchemaCache.getDiagnostics`               | remove; derive from build deps | −~30 строк             | —                                 | P1   |
| X-03      | реэкспорт-фасад, callback `buildPropertiesFromSignatures`, 2-й лимит глубины | inline/merge                   | −~40 строк             | —                                 | P3   |
| C-03/C-08 | 3× isExternal, 3× «исходник проекта»                                         | consolidate                    | −~20 строк             | —                                 | P3   |
| H-02      | лишние export, `generateDocsWithResolver`, CLI-валидация                     | remove                         | −~60 строк             | —                                 | P4   |

## Keep as-is

- `DocgenProject` как граница адаптера; `ConsumerGraph` локально в Vite.
- Callback `extractPropertiesFromType` в heritage: настоящий рекурсивный цикл.
- static-reference pass в `schema-build.ts`: покрывает зависимости, отфильтрованные из вывода.
