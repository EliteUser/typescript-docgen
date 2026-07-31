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
- load virtual schema modules;
- invalidate consumers and virtual modules during HMR.

`packages/vite-plugin/src/transform/transform.ts` is syntax-only. It parses
with OXC, finds the imported `getDocs` binding from `@synthfall/oxc-ts-docgen`,
ignores shadowed locals, and accepts:

```ts
getDocs<MyType>();
getDocs({ path: "./types", symbol: "MyType" });
getDocs([{ id: "my-type", path: "./types", symbol: "MyType" }] as const);
```

`packages/vite-plugin/src/transform/vue-sfc-transform.ts` extracts inline
`<script>` and `<script setup lang="ts">` content and applies the same module
transform without touching template/style blocks.

The transform plans every overwrite, removal, and virtual import in original
source coordinates, then applies the complete plan once with `magic-string`.
Vue plans both supported script blocks against one full-SFC editor and one
source-wide virtual-binding allocator. Module and SFC transforms return
boundary-high-resolution source maps with embedded original source.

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

`DocgenProject` owns adapter-neutral dependency records, source/configuration
invalidation, and schema rebuild closure. `packages/vite-plugin/src/graph`
stores only consumer relationships needed for Vite module invalidation.

## Core Flow

`packages/docgen/src/public/api.ts` exposes:

- `getDocs()` runtime stub;
- `generateDocs()`;
- `generateDocsFromSource()`;
- `generateDocsResultFromSource()` for diagnostics and dependency records.

Generation steps:

1. Resolve config from `packages/docgen/src/public/config.ts`.
2. Parse with `TypeResolver.parseFileCached()`.
3. Resolve the target through the pure `resolveDocEntry()` pipeline.
4. Build static output with `packages/docgen/src/builders`.
5. Route to semantic fallback when static extraction marks a semantic boundary.
6. Attach related entries while a build-scoped recorder captures completed-entry
   sources, property locations, heritage and reference targets, actual resolver
   traces, static references, and project configuration files.
7. Return `DocSchema` plus build metadata for adapters.

Dependency records are not reconstructed by resolving the completed schema a
second time. Structural facts are recorded when an entry is completed, and
resolver traces are captured while references are annotated.

`packages/docgen/src/project/docgen-project.ts` is the official adapter facade.
It hides `ProjectTypeIndex`, `ProjectSchemaCache`, `TypeResolver`, diagnostics,
dependency indexes, and semantic service lifetime behind a stable package-root
export. Adapters read through `getSchemaBuildResult()` and mutate project state
atomically through `refreshFile()`.

## Resolver Rules

The resolver stack is deterministic and bounded:

- local declaration lookup;
- relative/absolute resolution through `ModuleResolver`;
- extension aliases and directory `index.ts` candidates;
- tsconfig `baseUrl` and wildcard `paths` through `oxc-resolver`;
- explicit, aliased, and star type re-exports through common barrels;
- exported-symbol visibility for imported targets and re-export traversal;
- cross-file `extends`;
- bounded generic substitution for local object-property extraction.

Private declarations must not be compiled through imported, object, batch,
star re-export, or explicit re-export paths.

Diagnostics from module resolution and semantic tsconfig parsing surface through
the same Vite warning/build-error path.

## Semantic Fallback

Semantic modules are the only modules that import TypeScript checker APIs.
`TypeScriptSemanticService` keeps persistent services keyed by explicit
tsconfig, nearest tsconfig, or a default project bucket.

Fallback is used for property sets that syntax cannot safely compute:

- complex utility aliases;
- mapped, conditional, indexed-access, and `keyof` patterns;
- object-like unions that require branch merging;
- tuples, arrays, function types, nested object literals;
- source-aware related types and in-memory `generateDocsFromSource()` paths.

Fallback returns normalized intermediate property/type data. Final
`DocSchema` generation remains in the shared schema layer.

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

- `pnpm changeset` records user-visible package changes.
- `pnpm release:version` applies versions and changelogs.
- `pnpm release:publish` builds, verifies release artifacts, and publishes.
- `.github/workflows/ci.yml` runs verification, security, performance, and the
  Node 22.12/Vite 7–8 compatibility matrix on every pull request and branch push.
- The Changesets release job waits for verification, compatibility, and
  performance jobs before it can run on `master`.
- CI uses `pnpm/action-setup`, which reads the version from the root
  `packageManager` field.
- Publishing requires `NPM_TOKEN` and emits npm provenance metadata.

The two packages are fixed together because the Vite adapter depends on the
core schema/runtime contract.
