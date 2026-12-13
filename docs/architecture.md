# Project Architecture

`typescript-docgen` turns explicit `getDocs()` targets into stable `DocSchema`
JSON for custom documentation UIs.

```mermaid
flowchart LR
  source["Vite source\ngetDocs target"]
  scanner["OXC scanner\nbinding + calls"]
  registry["TypeRegistry\nVite consumer state"]
  project["DocgenProject\ncache + dependency state"]
  resolver["TypeResolver\ntsconfig selection"]
  semantic["TypeScript checker\npersistent service"]
  schema["DocSchema v1"]
  hmr["Vite HMR\nwatch + invalidation"]

  source --> scanner --> registry --> project
  project --> resolver --> semantic --> schema
  schema --> registry --> source
  registry --> hmr
```

## Product Boundary

`typescript-docgen` documents exactly the requested TypeScript type:

```ts
const docs = getDocs<MyType>();
const docs = getDocs({ path: "./types", symbol: "MyType" });
const examples = getDocs([{ id: "my-type", path: "./types", symbol: "MyType" }] as const);
```

It is not a site generator, TypeDoc replacement, Storybook output tool, or
React component detector. User interfaces consume `DocSchema` and decide how to
render it.

## Package Responsibilities

| Path                   | Responsibility                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/docgen`      | Core schema generation on the TypeScript checker, config, project cache, schema dependencies, CLI, and `getDocs()` runtime stub.           |
| `packages/vite-plugin` | Vite lifecycle, call scanning, transforms, Vue SFC script support, registry, consumer graph, HMR invalidation, and virtual schema modules. |
| `packages/playground`  | Private development app and curated schema-rendering UI.                                                                                   |

Published packages support Node.js >=22.13.0. Workspace tooling requires
Node.js ^22.18.0, ^24.11.0, or >=26.0.0.

## Source Layout

Core:

- `packages/docgen/src/index.ts`: public package root.
- `packages/docgen/src/cli.ts`: CLI entry.
- `packages/docgen/src/public`: generation API.
- `packages/docgen/src/config`: config, presets, and ignored type names.
- `packages/docgen/src/schema`: schema types and schema build pipeline.
- `packages/docgen/src/project`: `DocgenProject`, schema cache, disk cache,
  dependency index.
- `packages/docgen/src/resolver`: the TypeScript services of a configuration.
- `packages/docgen/src/semantic`: language service, module and export resolution,
  dependencies, and property/type/JSDoc/source conversion.
- `packages/docgen/src/model`, `utils`: `DocType` helpers, path, diagnostics,
  tsconfig, and property filter utilities.

Vite plugin:

- `packages/vite-plugin/src/index.ts`: public package root.
- `packages/vite-plugin/src/plugin.ts`: Vite plugin lifecycle.
- `packages/vite-plugin/src/scanner`: `getDocs()` call scanner.
- `packages/vite-plugin/src/transform`: module transform, writer, Vue SFC
  transform.
- `packages/vite-plugin/src/registry`: `TypeRegistry`.
- `packages/vite-plugin/src/graph`, `utils`: consumer graph and path helpers.

Tests mirror the source domains under `packages/*/tests/{public,resolver,...}`.

## Runtime Flow

1. `docgenPlugin()` creates a fresh `TypeRegistry` in every `buildStart`; hooks
   that run earlier create one lazily. A `vite build --watch` rebuild keeps the
   registry, which `watchChange` refreshes like HMR, and closing the watcher
   disposes it.
2. The registry owns a core `DocgenProject` facade. Under `vite serve` it gets
   Vite's `cacheDir` unless `cache: false`, so a restarted dev server serves the
   schemas whose files did not change without loading TypeScript.
3. The transform only parses modules, including Vue SFCs, that contain `getDocs`.
4. OXC scanning finds the imported `getDocs` binding, ignores shadowed local
   bindings, and identifies each generic target's type scope.
5. Generic targets resolve local or imported named types; imported, object, and
   batch targets resolve exported TypeScript module symbols.
6. Core records schema dependencies; the registry only records Vite consumer
   relationships.
7. The transform emits inline `JSON.parse(...)` output or a virtual schema
   module import.
8. HMR calls `DocgenProject.refreshFile()`, which rebuilds the schemas depending
   on the file and reports the keys whose result changed, with the previous
   targets of imports that now resolve elsewhere or not at all, then invalidates
   their consumers. An edit that changes neither sends no update. Under the dev
   server dependencies are watched rather than passed to `addWatchFile`, which
   would make Vite treat them as imports. Loaded virtual schema modules are type
   consumers too. Imports retain the missing paths tried before their target, so
   creating one of those files recovers or moves the consumers.

Unresolved but recoverable dev calls are left in place with watch dependencies.
Build mode fails so incomplete schemas are not shipped. Under `vite build --watch`
a missing target file is not watched: creating it does not start a rebuild, but
the next edit of the consumer does.

## One Engine

```txt
The TypeScript checker is the only source of truth about types, modules, and tsconfig.
OXC stays in the Vite plugin: it finds getDocs() calls and edits their source.
```

Core builds a schema only when something asks for it; nothing scans the project.
A build that finds nothing stays cached with the files that could change that, so
a type that appears later is reported to whoever asked for it.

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

File-based generation and the CLI use absolute source paths. For source strings,
the declaration can retain a relative file name even when property paths are absolute.
`TypeRegistry` copies the schema for the client and makes source and target paths
relative to the Vite root. Inline output does this during transform, virtual modules
during load. Tag values, batch metadata, core caches and dependencies stay unchanged.

## Public API Boundary

The `@synthfall/typescript-docgen` root exports user APIs and the `DocgenProject`
adapter facade. Resolver, cache, and semantic primitives remain
source-internal implementation details. Do not reintroduce hidden
`@synthfall/typescript-docgen/internal` subpaths.

The Vite transform must stay syntax-only. It must not query TypeScript semantic
types directly; semantic work belongs behind core `DocgenProject` and resolver
facades.

## Release Flow

Changesets owns semantic versioning and changelogs. The two
published packages are fixed together so the schema/runtime and Vite adapter
versions stay aligned.

Maintainers add changesets for requested releases with `pnpm changeset`. The unified `CI`
workflow runs verification, dependency security, fixed performance budgets,
release artifact checks, and the Node 22.13/Vite 7–8 compatibility matrix for
pull requests and every branch push. Once those jobs pass on `master`, Changesets
opens or updates the version PR. When its merge bumps the version and consumes
the changesets, CI verifies the archives and stages both packages on npm.

For the first release under the new names, only the staging step reads the
`NPM_TOKEN` secret. It needs write access to the scope with no 2FA bypass.
Review both staged versions on npmjs.com and approve them together with 2FA.
Once both names exist, configure GitHub Actions as a trusted publisher for each
package (`EliteUser/typescript-docgen`, workflow `ci.yml`) before switching CI to OIDC.

## Maintainer Commands

Enable Corepack once so plain `pnpm` commands use the version pinned by the
root `packageManager` field (pnpm 12.18.0). Development builds require Node 22.18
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
pnpm --filter "@synthfall/*" -r stage publish --dry-run --no-git-checks
```

The root `pnpm typecheck` also checks package tests, benchmarks, and performance
files. The compatibility job builds with Node 24, then runs packed consumers
on Node 22.13 for both Vite 7 and 8. The release job builds on Node 22.18.

Package commands:

```bash
pnpm --filter @synthfall/typescript-docgen run build
pnpm --filter @synthfall/typescript-docgen run typecheck
pnpm --filter @synthfall/typescript-docgen-vite run build
pnpm --filter @synthfall/typescript-docgen-vite run typecheck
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
