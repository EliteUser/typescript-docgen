# Project Architecture

`oxc-ts-docgen` turns explicit `getDocs()` targets into stable `DocSchema`
JSON for custom documentation UIs.

```mermaid
flowchart LR
  source["Vite source\ngetDocs target"]
  scanner["OXC scanner\nbinding + calls"]
  registry["TypeRegistry\nVite consumer state"]
  project["DocgenProject\nindex + cache + dependency state"]
  resolver["TypeResolver\nparser + module resolver"]
  static["Static builders\nOXC property extraction"]
  semantic["TypeScript semantic fallback\npersistent service"]
  schema["DocSchema v1"]
  hmr["Vite HMR\nwatch + invalidation"]

  source --> scanner --> registry --> project
  project --> resolver --> static --> schema
  static -. semantic boundary .-> semantic --> schema
  schema --> registry --> source
  registry --> hmr
```

## Product Boundary

`oxc-ts-docgen` documents exactly the requested TypeScript type:

```ts
const docs = getDocs<MyType>();
const docs = getDocs({ path: "./types", symbol: "MyType" });
const examples = getDocs([{ id: "my-type", path: "./types", symbol: "MyType" }] as const);
```

It is not a site generator, TypeDoc replacement, Storybook output tool, or
React component detector. User interfaces consume `DocSchema` and decide how to
render it.

## Package Responsibilities

| Path                   | Responsibility                                                                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/docgen`      | Core schema generation, config, parser indexes, resolver, static builders, semantic fallback, project cache, schema dependencies, CLI, and `getDocs()` runtime stub. |
| `packages/vite-plugin` | Vite lifecycle, call scanning, transforms, Vue SFC script support, registry, consumer graph, HMR invalidation, and virtual schema modules.                           |
| `playground`           | Development app and curated schema-rendering UI.                                                                                                                     |

Published packages support Node.js >=22.13.0. Workspace tooling requires
Node.js >=22.18.0.

## Source Layout

Core:

- `packages/docgen/src/index.ts`: public package root.
- `packages/docgen/src/cli.ts`: CLI entry.
- `packages/docgen/src/public`: API, config, and presets.
- `packages/docgen/src/schema`: schema types and schema build pipeline.
- `packages/docgen/src/project`: `DocgenProject`, project type index, schema
  cache.
- `packages/docgen/src/builders`: static OXC entry/property/type and heritage
  builders.
- `packages/docgen/src/resolver`: parser indexes, module resolver, re-export
  traversal, generics, related entries, source references.
- `packages/docgen/src/semantic`: TypeScript language service fallback and
  semantic property/type/JSDoc/source conversion.
- `packages/docgen/src/graph`, `model`, `utils`: schema dependencies, normalized
  model helpers, path/JSDoc/source utilities.

Vite plugin:

- `packages/vite-plugin/src/index.ts`: public package root.
- `packages/vite-plugin/src/plugin.ts`: Vite plugin lifecycle.
- `packages/vite-plugin/src/scanner`: `getDocs()` call scanner.
- `packages/vite-plugin/src/transform`: module transform, writer, Vue SFC
  transform.
- `packages/vite-plugin/src/registry`: `TypeRegistry` and source resolver.
- `packages/vite-plugin/src/graph`, `utils`: consumer graph and path helpers.

Tests mirror the source domains under `packages/*/tests/{public,resolver,...}`.

## Runtime Flow

1. `docgenPlugin()` creates a fresh `TypeRegistry` in every `buildStart`, so each
   `vite build --watch` rebuild starts clean; hooks that run earlier create one
   lazily.
2. The registry owns a core `DocgenProject` facade.
3. `DocgenProject` scans source files with `ProjectTypeIndex`, respecting
   include/exclude pruning and `include: []` as include-all.
4. The transform only parses modules, including Vue SFCs, that contain `getDocs`.
5. OXC scanning finds the imported `getDocs` binding, ignores shadowed local
   bindings, and identifies each generic target's type scope.
6. Generic targets resolve local or imported named types; imported, object, and
   batch targets resolve exported TypeScript module symbols.
7. Core records schema dependencies; the registry only records Vite consumer
   relationships.
8. The transform emits inline `JSON.parse(...)` output or a virtual schema
   module import.
9. HMR calls `DocgenProject.refreshFile()`, which rebuilds the schemas depending
   on the file and reports the keys whose result changed, then invalidates their
   consumers. An edit that changes no schema sends no update. Under the dev
   server dependencies are watched rather than passed to `addWatchFile`, which
   would make Vite treat them as imports. Loaded virtual schema modules are type
   consumers too. Missing
   relative targets retain exact file candidates so creation events can also
   recover consumers.

Unresolved but recoverable dev calls are left in place with watch dependencies.
Build mode fails so incomplete schemas are not shipped.

## Hybrid Core

```txt
OXC handles syntax, indexing, transforms, source locations, cheap property extraction, and HMR inputs.
TypeScript handles property sets that require checker semantics.
Docgen normalizes both into DocSchema.
```

Static builders handle local declarations, imports, common barrels, interface
heritage, enum members, function signatures, object literals, and bounded
utility composition.

Hybrid mode routes unsupported object-like shapes to semantic fallback:

- mapped and conditional types;
- indexed access and `keyof` patterns;
- semantic-only utility helpers;
- object-like unions that need branch property merging;
- source-aware related types and in-memory generation paths.

Static mode may preserve unresolved/reference/display output for unsupported
patterns. Hybrid mode should prefer semantic fallback, reference/display output,
or diagnostics instead of silent successful empty property lists.

## Schema Contract

Normal output is JSON-compatible:

```ts
type DocSchema = {
  version: 1;
  entries: DocEntry[];
  related?: DocEntry[];
};
```

`DocEntry` represents one requested declaration. `DocProperty` represents a row
or object member. `DocType` represents structured type data when reliable and
opaque/display output when expansion would be noisy or unsafe.

Schema output contains no resolver state, dependencies, or debug data.

## Public API Boundary

The `@synthfall/oxc-ts-docgen` root exports user APIs and the `DocgenProject`
adapter facade. Resolver, parser, graph, cache, and semantic primitives remain
source-internal implementation details. Do not reintroduce hidden
`@synthfall/oxc-ts-docgen/internal` subpaths.

The Vite transform must stay syntax-only. It must not query TypeScript semantic
types directly; semantic work belongs behind core `DocgenProject` and resolver
facades.

## Release Flow

Changesets owns semantic versioning, changelogs, and npm publishing. The two
published packages are fixed together so the schema/runtime and Vite adapter
versions stay aligned.

Maintainers add changesets for requested releases with `pnpm changeset`. The unified `CI`
workflow runs verification, dependency security, fixed performance budgets,
release artifact checks, and the Node 22.13/Vite 7–8 compatibility matrix for
pull requests and every branch push. Pushes to `master` open a version PR or
publish packages only after those jobs pass. `pnpm release:publish` builds,
verifies publishable artifacts, and publishes with npm provenance; it does not
repeat the code-quality pipeline.

## Maintainer Commands

Enable Corepack once so plain `pnpm` commands use the version pinned by the
root `packageManager` field (pnpm 12.6.0). Development builds require Node 22.18
or newer on the Node 22 line, or Node 24.11 or newer on the Node 24 line.
Published packages remain compatible with Node 22.13:

```bash
corepack enable pnpm
pnpm install --frozen-lockfile
```

Root commands:

```bash
pnpm test
pnpm typecheck
pnpm lint
pnpm format
pnpm format:check
pnpm security:check
pnpm perf:check
pnpm bench
pnpm build
pnpm release:check
pnpm changeset
pnpm release:version
pnpm release:publish
```

The root `pnpm typecheck` also checks package tests, benchmarks, and performance
files. The compatibility job builds with Node 24, then runs packed consumers
on Node 22.13 for both Vite 7 and 8. The release job builds on Node 22.18.

Package commands:

```bash
pnpm --filter @synthfall/oxc-ts-docgen run build
pnpm --filter @synthfall/oxc-ts-docgen run typecheck
pnpm --filter @synthfall/oxc-ts-docgen-vite run build
pnpm --filter @synthfall/oxc-ts-docgen-vite run typecheck
pnpm --filter playground run dev
```

## Key Tests

```bash
pnpm exec vitest run \
  packages/docgen/tests/public/api.test.ts \
  packages/docgen/tests/resolver/resolver.test.ts \
  packages/docgen/tests/contracts/architecture-contracts.test.ts \
  packages/vite-plugin/tests/transform/transform.test.ts \
  packages/vite-plugin/tests/plugin/plugin.test.ts
```

Broader release confidence:

```bash
pnpm test
pnpm typecheck
pnpm lint
pnpm security:check
pnpm perf:check
pnpm build
pnpm release:check
```
