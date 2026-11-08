# Architecture Deep Dive

This file keeps the operational details that are too specific for the README
but still useful when changing resolver, semantic fallback, Vite transform, or
HMR behavior.

## Vite Flow

`packages/vite-plugin/src/plugin.ts` owns Vite lifecycle state:

- create/dispose `TypeRegistry`;
- initialize project scanning in `buildStart`;
- route `transform()` to module or Vue SFC transforms;
- emit dev warnings or build errors for resolver diagnostics;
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
- initialize the core project;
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
For missing relative targets, core supplies exact extension and directory-index
candidates through a separate adapter-facing query, leaving resolved dependency
paths unchanged. Vite watches their nearest existing parent directories and connects only those
candidate paths to consumers. The plugin handles Vite 7 and 8 file events through
`hotUpdate` only: Vite skips `handleHotUpdate` for plugins that define `hotUpdate`.
One file event reaches `hotUpdate` once per environment, so the plugin refreshes
core once per file and timestamp. Virtual schema modules are always addressed as
`virtual:oxc-ts-docgen/schema?config=…&source=…&type=…`; the format lives in
`transform-writer.ts`.

## Core Flow

`packages/docgen/src/public/api.ts` exposes:

- `getDocs()` runtime stub;
- `generateDocs()`;
- `generateDocsFromSource()`;
- `generateDocsResultFromSource()` for diagnostics and dependencies.

Generation steps:

1. Resolve config from `packages/docgen/src/public/config.ts`.
2. Parse with `TypeResolver.parseFileCached()`.
3. Resolve the target through the pure `resolveDocEntry()` pipeline.
4. Build static output with `packages/docgen/src/builders`.
5. Route to semantic fallback when static extraction marks a semantic boundary.
6. Attach related entries while a build-scoped recorder captures completed-entry
   sources, property locations, heritage and reference targets, actual resolver
   traces for primary and related entries, static references, and project
   configuration files.
7. Return `DocSchema` plus build metadata for adapters.

Dependency records are not reconstructed by resolving the completed schema a
second time. Structural facts are recorded when an entry is completed, and
resolver traces are captured while references are annotated. The build also runs
inside `TypeResolver.collect()`, which records every source file the resolver
read or attempted, including transitive heritage parents that contribute no
output properties, and the diagnostics those reads produced.

Build diagnostics are scoped to the build: a result carries resolver setup
diagnostics (`tsconfig-*`, `resolver-setup-failed`), diagnostics of files and
module resolutions that build touched, and its static-extraction diagnostics.
`DocgenProject.getDiagnostics()` reports the resolver's current state, so a
repaired file no longer reports its old parse failure.

`packages/docgen/src/project/docgen-project.ts` is the official adapter facade.
It hides `ProjectTypeIndex`, `ProjectSchemaCache`, `TypeResolver`, diagnostics,
dependency indexes, and semantic service lifetime behind a stable package-root
export. Adapters read through `getSchemaBuildResult()` and mutate project state
atomically through `refreshFile()`.
Configuration refresh restores and rebuilds previously successful on-demand
targets outside the configured scan before reporting affected and removed keys.

On the checker path a schema depends on the files its declaration reaches through
symbols: `semantic-dependencies.ts` follows every identifier, including aliases,
`export *` chains and what the result does not show, such as the condition of a
conditional type. A failed import adds the paths where its module could appear.
Files that declare something global (`declare global`, `declare module`, scripts)
are not found this way, so a change to one rebuilds every schema. Rebuilding is
cheap to over-approximate: `refreshFile()` compares each result with the previous
one and reports only the keys that changed. A created or deleted file makes the
language service start over, because it keeps failed module resolutions while no
file changes version; the shared document registry keeps the parsed files.

## Resolver Rules

The resolver stack is deterministic and bounded:

- local declaration lookup;
- relative/absolute resolution through `ModuleResolver`;
- extension aliases and directory `index.ts` candidates;
- tsconfig `baseUrl` and wildcard `paths` through `oxc-resolver`;
- explicit, aliased, and star type re-exports through common barrels;
- exported-symbol visibility for imported targets and re-export traversal;
- cross-file `extends`, with inherited properties deduplicated first-wins and
  overridden by own properties;
- interface declaration merging across repeated declarations in one file;
- bounded generic substitution for local object-property extraction.

Private declarations must not be compiled through imported, object, batch,
star re-export, or explicit re-export paths.
Default-only declarations resolve only through `default`; star exports never
forward `default`.

Core tsconfig validation and the semantic service share TypeScript's JSONC
parser, including BOM, comments, and trailing commas. Diagnostics from module
resolution and semantic tsconfig parsing surface through
the same Vite warning/build-error path.

## Semantic Fallback

Semantic modules are the only modules that import TypeScript checker APIs.
`TypeScriptSemanticService` keeps persistent services keyed by explicit
tsconfig, nearest tsconfig, or a default project bucket.
The resolution controller calls the semantic entry builder directly when a
hybrid static result requires fallback.

Fallback is used for property sets that syntax cannot safely compute:

- complex utility aliases;
- mapped, conditional, indexed-access, and `keyof` patterns;
- object-like unions that require branch merging;
- tuples, arrays, function types, nested object literals;
- source-aware related types and in-memory `generateDocsFromSource()` paths.

Fallback returns normalized intermediate property/type data. Final
`DocSchema` generation remains in the shared schema layer. A fallback target
that is not object-like, such as `ReturnType<typeof f>` resolving to `string`,
`keyof Props`, or `Props["size"]`, succeeds with no properties and the checker
type as `entry.type`.

Preset display aliases (`React.ReactNode` → `ReactNode`) are applied once, in
the shared reference-annotation pass, so static and semantic entries render the
same reference. Preset ignore names apply only to unresolved or external
declarations; user `ignoreTypes` match by name.

## Output Rules

Prefer structured `DocType` when cheap and reliable. When a type cannot be
safely evaluated:

- preserve a reference when the type name is known;
- preserve readable display/opaque output for complex semantic types;
- use diagnostics instead of silent successful empty property lists;
- never emit fake normal-output props such as `__unresolved`.

Filtering is policy-driven. Semantic-only union branch properties must not be
filtered solely because they lack JSDoc.

## Release Rules

Changesets is the release source of truth:

- Maintainer-requested `pnpm changeset` records user-visible package changes.
- `pnpm release:version` applies versions and changelogs.
- `pnpm release:publish` builds, verifies release artifacts, and publishes.
- `.github/workflows/ci.yml` runs verification, security, performance, and the
  Node 22.13/Vite 7–8 compatibility matrix on every pull request and branch push.
- The Changesets release job waits for verification, compatibility, and
  performance jobs before it can run on `master`.
- CI uses `pnpm/action-setup`, which reads the version from the root
  `packageManager` field.
- Publishing requires `NPM_TOKEN` and emits npm provenance metadata.

The two packages are fixed together because the Vite adapter depends on the
core schema/runtime contract.
