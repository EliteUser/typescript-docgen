# Architecture Deep Dive

This file keeps the operational details that are too specific for the README
but still useful when changing the checker code, Vite transform, or HMR behavior.

## Vite Flow

`packages/vite-plugin/src/plugin.ts` owns Vite lifecycle state:

- create/dispose `TypeRegistry`, a fresh one in every `buildStart` except a
  `vite build --watch` rebuild, which keeps it current through `watchChange`;
- pass Vite's `cacheDir` to core under `vite serve` unless `cache: false`;
- route `transform()` to module or Vue SFC transforms;
- emit dev warnings or build errors in `buildStart` for project setup
  (`tsconfig-*`) diagnostics; a schema's own diagnostics come with its build;
- load virtual schema modules and register each as a consumer of its type;
- invalidate consumers during HMR.

`packages/vite-plugin/src/transform/transform.ts` is syntax-only. One OXC module
scan records imported type names, scope-checked `getDocs` calls, generic type
bindings, and import usage for cleanup. It ignores shadowed locals and accepts:

```ts
getDocs<MyType>();
getDocs({ path: "./types", symbol: "MyType" });
getDocs([{ id: "my-type", path: "./types", symbol: "MyType" }]);
```

`packages/vite-plugin/src/transform/vue-sfc-transform.ts` uses Vue's official
SFC descriptor parser to locate inline `<script>` and `<script setup>` content.
It skips comments, external scripts, unsupported languages, and malformed
descriptors without touching template/style blocks.

The transform plans every overwrite, removal, and virtual import in original
source coordinates, then applies the complete plan once with `magic-string`.
Vue plans both supported script blocks against one full-SFC editor and one
source-wide virtual-binding allocator. Module and SFC transforms return
boundary-high-resolution source maps with embedded original source.
The shared schema writer escapes `<` in generated JavaScript string literals
so documentation and batch metadata cannot terminate a surrounding SFC script.
Both output modes preserve metadata keys as JSON data, including empty keys
and `__proto__`.

The transform resolves targets through the registry. It does not call
TypeScript checker APIs. Dev mode preserves recoverable unresolved calls so HMR
can recover; build mode fails.

## Registry And HMR

`packages/vite-plugin/src/registry/type-registry.ts` adapts Vite to core
`DocgenProject`:

- map consumer modules to requested type keys;
- ask core for schemas and build results;
- call the atomic core refresh API for source and configuration changes;
- return affected consumers for Vite invalidation.

`DocgenProject` owns adapter-neutral schema dependencies, source/configuration
invalidation, and schema rebuild closure. `packages/vite-plugin/src/graph`
stores only consumer relationships needed for Vite module invalidation. A
resolved virtual schema id becomes a type consumer when Vite loads it, so no
separate virtual-module map exists; an id whose `getDocs()` call was removed
stays registered until it is loaded again, which at most invalidates it once
more.
`resolveImportedType()` and the schemas also return the missing source paths
TypeScript tried before an import's target, or all of them when there is none. Vite watches their nearest existing parent directories and connects only those
candidate paths to consumers. The plugin handles Vite 7 and 8 file events through
`hotUpdate` only: Vite skips `handleHotUpdate` for plugins that define `hotUpdate`.
One file event reaches `hotUpdate` once per environment, so the plugin refreshes
core once per file and timestamp. Virtual schema modules are always addressed as
`virtual:typescript-docgen/schema?config=…&source=…&type=…`; the format lives in
`transform-writer.ts`.

## Core Flow

`packages/docgen/src/public/api.ts` exposes:

- `getDocs()` runtime stub;
- `generateDocs()`;
- `generateDocsFromSource()`;
- `generateDocsResultFromSource()` for diagnostics and dependencies.

Generation steps:

1. Resolve config from `packages/docgen/src/config/config.ts`.
2. Select the tsconfig that owns the file and its `TypeScriptSemanticService`.
3. Read the file: a failure is `source-file-missing` or `source-read-failed`, a
   syntax error in it is `source-parse-failed`. `generateDocs*` throws for these.
4. Find the target symbol and collect the files it reaches.
5. Build the entry and, from the symbols its surviving references point to, the
   related entries. TypeScript reads what it can from a file with a syntax error,
   so a reached file with one is reported as `source-parse-failed` too.
6. Return `DocSchema` plus build metadata for adapters.

Build diagnostics are scoped to the build: a result carries setup diagnostics
(`tsconfig-*`) and the diagnostics of the files and imports that build used.
`DocgenProject.getDiagnostics()` reports the current state, so a repaired file no
longer reports its old parse failure.

TypeScript decides what is a syntax error. `interface A<> {}`, `enum E { 1 }`, and
`readonly readonly a` are errors of its checker rather than of its parser, so they
are documented without a diagnostic.

`packages/docgen/src/project/docgen-project.ts` is the official adapter facade.
It hides `ProjectSchemaCache`, `TypeResolver`, diagnostics, dependency indexes,
and semantic service lifetime behind a stable package-root export. Adapters read
through `getSchemaBuildResult()` and mutate project state atomically through
`refreshFile()`, which returns its kind and `affectedKeys`; a
key whose schema disappeared is among them, and the adapter reads the current
result again. Configuration refresh rebuilds and reports every type asked for so
far. Without a configured `tsconfig`, any `tsconfig.json` counts as configuration:
a new one can become the nearest of any file.

A schema depends on the files its declaration reaches through
symbols: `semantic-dependencies.ts` follows every identifier, including aliases,
`export *` chains and what the result does not show, such as the condition of a
conditional type. Every import also adds the missing paths tried before its module, such as `a.ts`
for `a/index.ts`: creating one moves the import. The language service keeps these
paths per specifier and importing file until the project changes.
Files that declare something global (`declare global`, `declare module`, scripts)
are not found this way, so a change to one rebuilds every schema. Rebuilding is
cheap to over-approximate: `refreshFile()` compares each result with the previous
one and reports only the keys that changed. It also resolves again the imports the
file could affect, all of them after a global declaration changed, and reports the
previous target of each one that moved. A created or deleted file makes the
language service start over, because it keeps failed module resolutions while no
file changes version; the service's document registry keeps the parsed files. So
does the first event for a script file the service has not read yet: it cannot
tell such a file from a new one.

## Disk Cache

`packages/docgen/src/project/project-disk-cache.ts` keeps successful schema and
import results of a `DocgenProject` created with `cacheDir`. It never imports
TypeScript, and `ProjectSchemaCache` stays the only in-memory representation: a
restored record moves there when it is first asked for.

- **File:** `<cacheDir>/typescript-docgen/<sha256 of cwd and config>.json`. Its
  identity also covers the format, the TypeScript version from
  `typescript/package.json`, and a hash of the core module file, because the
  package version does not change between local builds.
- **Checks on load:** a different identity or an unreadable file is a miss. Then,
  for the whole file: the lockfile nearest to `cacheDir`, the tsconfig chain, known
  files with global declarations, and a walk of the tsconfig include directories
  (without `node_modules` and dot directories) in which a new or changed script
  that reads like global declarations is a miss. Then per record: every dependency
  path, and without an explicit `tsconfig`, the nearest `tsconfig.json` of its
  file.
- **Fingerprints:** size and modification time, and a sha256 of the content when
  they differ. A path that should be missing is fingerprinted as missing. A record
  takes its fingerprints right after its build.
- **Global declarations without TypeScript:** a non-empty script without top-level
  `import`/`export`, or one with `declare global` or `declare module "…"`, may
  declare global types. `refreshFile()` applies the same rule, so such a change
  rebuilds every schema even before TypeScript loads.
- **Lockfile during a session:** `refreshFile()` treats it as configuration.
  Installing packages changes files nobody watches, so the TypeScript services are
  reloaded before anything built from those files is kept.
- **Writing:** one JSON file, after a one-second debounce and synchronously in
  `dispose()`, through a temporary file and a rename; write errors are ignored.
  Nothing is written without a lockfile or with `tsconfig-*` setup diagnostics.
- **Diagnostics:** while the file is valid and no project is loaded,
  `getDiagnostics()` reports nothing instead of loading the configured tsconfig.

The first edit that reaches a restored schema loads TypeScript and costs what a
cold start does. Function options are keyed by their source text, not by what
they close over.

## Performance

Every one-off generation (`generateDocs*`, the CLI) builds a TypeScript program of
its own. The TypeScript library files (`lib.*.d.ts`) never change, so one
document registry keeps them parsed for the whole process; every other file
belongs to the service that read it and is released with it.

`pnpm perf:check` budgets follow the scenarios measured on a real project before
the move to the checker: a one-off generation from source and across files, and,
on a generated 1,000-file project, the first schema, a start from the disk cache,
an edit to schema, and a configuration refresh. Plus a warm Vite transform. A budget leaves about three
times the median of a development machine.

## Resolver Rules

TypeScript resolves everything: `resolveModuleName` with the project's options for
imports, `tryGetMemberInModuleExports` and alias chains for exports, the checker
for `extends`, declaration merging, and generics.

Private declarations must not be compiled through imported, object, batch,
star re-export, or explicit re-export paths.
Default-only declarations resolve only through `default`; star exports never
forward `default`.

TypeScript reads tsconfig files, including BOM, comments, and trailing commas.
A configured file that does not exist is `tsconfig-not-found`, a wrong shape of
`compilerOptions`, `baseUrl`, or `paths` is `tsconfig-unsupported`, and what TypeScript
rejects is `tsconfig-invalid`, except for a project without input files: a target
outside the project joins the program anyway. Diagnostics surface through the same
Vite warning/build-error path.

## Checker

Semantic modules are the only modules that import TypeScript checker APIs.
`TypeResolver` keeps one persistent `TypeScriptSemanticService` per tsconfig that
lists a requested file (the explicit or nearest one, or a project it references),
plus a default project for files with no tsconfig above them.
A target that is not object-like, such as `ReturnType<typeof f>` resolving to `string`,
`keyof Props`, or `Props["size"]`, succeeds with no properties and the checker
type as `entry.type`.

The React preset display rule (`React.ReactNode` → `ReactNode`) is applied once, in
`buildSemanticReference`. Presets match a declaration by its file
(`getPresetDeclarationFile`), so they never cover project or unresolved types; user
`ignoreTypes` match by name, either the declared one or the one an import gives.
Properties the author includes by name (`Pick` keys, `children` of `PropsWithChildren`)
pass presets and `externalTypes: "reference"`. The checker does not tell them from
mass-inherited ones, so `findExplicitNames` reads their names from the written type. It
follows a type argument only where the generic type takes its properties, and reads a
declaration once per set of names its arguments bring.

`maxDepth` counts nesting the same way in the checker and the authored walk. Past
it an authored object literal is left to the checker, which keeps named types as
references and shows anything that would expand as text: a cyclic type would
expand forever.

## Output Rules

Prefer structured `DocType` when cheap and reliable. When a type cannot be
safely evaluated:

- preserve a reference when the type name is known;
- preserve readable display/opaque output for complex semantic types;
- use diagnostics instead of silent successful empty property lists;
- never emit fake normal-output props such as `__unresolved`.

Filtering is policy-driven and recursive: properties of union branches follow the
same rules as any other nested property.

## Release Rules

Changesets is the release source of truth:

- Maintainer-requested `pnpm changeset` records user-visible package changes.
- `pnpm release:version` applies versions and changelogs.
- The version PR merge runs `pnpm release:publish`, which checks the archives
  before `changeset publish` publishes new versions.
- `.github/workflows/ci.yml` runs verification, security, performance, and the
  Node 22.13/Vite 7–8 compatibility matrix on every pull request and branch push.
- The Changesets release job waits for verification, compatibility, and
  performance jobs before it can run on `master`.
- CI uses `pnpm/action-setup`, which reads the version from the root
  `packageManager` field.
- Both packages use [npm Trusted Publishing](architecture.md) via GitHub Actions OIDC.

The two packages are fixed together because the Vite adapter depends on the
core schema/runtime contract.
