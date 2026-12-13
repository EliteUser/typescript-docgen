# @synthfall/oxc-ts-docgen-vite

## 0.2.2

### Patch Changes

- 8dedcab: Show explicitly picked external properties and React's `PropsWithChildren` in generated docs while keeping bulk inherited attributes hidden. Respect ignored import aliases through intermediate types and preserve the checker's handling of `undefined` in required properties.
- Updated dependencies [8dedcab]
  - @synthfall/typescript-docgen@0.2.2

## 0.2.1

### Patch Changes

- f1a3af5: Keep virtual schema imports after shebangs and module directives, including semicolonless directives followed by CRLF line endings.
- Updated dependencies [f1a3af5]
  - @synthfall/typescript-docgen@0.2.1

## 0.2.0

### Minor Changes

- 84c4d3b: ### Migrating from `@synthfall/oxc-ts-docgen` 0.1.0

  Replace `@synthfall/oxc-ts-docgen` with `@synthfall/typescript-docgen` and
  `@synthfall/oxc-ts-docgen-vite` with `@synthfall/typescript-docgen-vite`, and the
  `oxc-ts-docgen` command with `typescript-docgen`.

  - **Requirements.** Node.js 22.13 or newer and Vite 7 or 8. Vite 6 is no longer
    supported. Both packages ship ES modules only.
  - **Configuration.** Remove `analysis`, `buildMode`, `include`, `exclude`, and
    `experimentalDebug`: they no longer have any effect and are ignored without an error.
    The CLI rejects `--include` and `--exclude`. Types are now resolved by the TypeScript
    checker on demand, including dependencies behind pnpm links.
  - **Presets.** A preset matches a type by the file that declares it, not by its name, so
    your own type named like a library one is documented. `DEFAULT_CONFIG.ignoreTypes` is
    empty, and `DEFAULT_PRESETS`, `TYPESCRIPT_IGNORE_TYPES`, `REACT_IGNORE_TYPES`, and
    `DOM_IGNORE_TYPES` are no longer exported.
  - **Schema.** The `circular` flag of a reference and the `"unsupported"` heritage reason
    are gone. Property filters apply to nested object types too.
  - **Vite output.** `filePath` in `source` and `target` is relative to the Vite root. Match
    references by name and path. Custom JSDoc tags and batch metadata keep their values.
  - **Vite plugin.** Its name is `typescript-docgen`, and virtual IDs start with
    `virtual:typescript-docgen/schema`. The dev server keeps schemas between runs in
    `node_modules/.vite/typescript-docgen`; set `cache: false` to turn this off. Invalid
    `getDocs()` arguments are reported with file, line, and column.

  ### For adapter authors

  `DocgenProject` no longer indexes files: it builds a schema when one is requested.

  - Remove `initialize()`, `getConfig()`, and the `buildMode` and `configHash` constructor
    options. Keep the resolved config in the adapter.
  - Use `getSchemaBuildResult()` in place of `ensureEntry()`, `ensureSchema()`,
    `rebuildEntry()`, and the cache and index accessors.
  - Use `refreshFile()` in place of `processFile()` and `invalidateFile()`. After a source
    edit, `affectedKeys` includes keys for types whose schema or diagnostics changed
    and for previous targets of imports that now resolve elsewhere or no longer resolve.
    After a configuration change, it includes every key requested so far.
  - Use `resolveImportedType()` in place of `resolveImportedTypeSource()`,
    `resolveImportedTypeDependencies()`, and `resolveImportPath()`.
  - A build result has only `key`, `schema`, `dependencies`, and `diagnostics`. Read
    `dependencies: string[]` instead of `dependencyRecords`.
  - The `DocgenDebug*` types and the `DocgenProject*` types of the removed API are no longer
    exported.
  - Remove handlers for the diagnostics `resolver-setup-failed` and
    `static-extraction-incomplete`, and for the CLI error `file-excluded`.

### Patch Changes

- Updated dependencies [84c4d3b]
  - @synthfall/typescript-docgen@0.2.0

## 0.1.0

### Minor Changes

- e7278c5: Initial public release of the Vite-first TypeScript metadata generator.

  `@synthfall/oxc-ts-docgen` provides the `getDocs()` compile-time API, programmatic
  schema generation, the CLI, configuration presets, and the `DocSchema` types for
  custom documentation UIs.

  `@synthfall/oxc-ts-docgen-vite` compiles generic, object, and batch `getDocs()`
  targets in Vite projects, supports Vue SFC script blocks, tracks schema
  dependencies for HMR, and fails production builds when requested type targets
  cannot be resolved.

### Patch Changes

- Updated dependencies [e7278c5]
  - @synthfall/oxc-ts-docgen@0.1.0
