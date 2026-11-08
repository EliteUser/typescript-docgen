# @synthfall/oxc-ts-docgen

Core package for `oxc-ts-docgen`. It provides the structured doc schema,
programmatic generation APIs, the `getDocs()` runtime stub used by bundler
adapters, and the `oxc-ts-docgen` CLI.

Use this package directly when you want to generate documentation metadata from
Node.js, build a custom adapter, or import `getDocs()` in Vite application
source.

## Install

```bash
pnpm add @synthfall/oxc-ts-docgen
```

For Vite projects, install this package directly alongside the Vite adapter:

```bash
pnpm add -D @synthfall/oxc-ts-docgen @synthfall/oxc-ts-docgen-vite
```

`@synthfall/oxc-ts-docgen-vite` depends on this package internally, but strict
package managers still require `@synthfall/oxc-ts-docgen` to be a direct
dependency when your source imports `getDocs()`.

## Programmatic API

```typescript
import { generateDocs } from "@synthfall/oxc-ts-docgen";

const schema = generateDocs({
  filePath: "src/Button.ts",
  typeName: "ButtonProps",
  config: {
    externalTypes: "reference",
  },
});
```

`generateDocs()` returns a `DocSchema` for one requested type. The package also
exports schema/config types, `generateDocsFromSource()`,
`generateDocsResultFromSource()` for a JSON-safe result containing the schema,
diagnostics, and dependencies, and `DocgenProject` for official adapter
integrations. Adapters use `getSchemaBuildResult()` to read cached results and
`refreshFile()` to atomically refresh source or TypeScript configuration files.
Its `affectedKeys` lists the schemas whose result changed, so an edit that changes
no schema reports none.
Previously built types requested outside configured scanning, including explicit
`.d.ts` targets, are rebuilt when tracked tsconfig files change.
Adapters can query `resolveImportedType()`. It returns the declaration and the
files traversed, or a failure status with the files whose creation or change can
make the type resolvable.
Hybrid analysis evaluates direct indexed-access and conditional aliases when
their properties require TypeScript semantics. Default-only declarations are
available through `default`, but not through a named import or `export *`.

## Vite Runtime Stub

Application code imports `getDocs()` from this package:

```typescript
import { getDocs } from "@synthfall/oxc-ts-docgen";
import type { ButtonProps } from "./Button";

const docs = getDocs<ButtonProps>();
```

`getDocs()` is intentionally a compile-time API. It must be transformed by
`@synthfall/oxc-ts-docgen-vite`; calling it at runtime throws an error that points
to the missing Vite configuration.

## CLI

```bash
npx oxc-ts-docgen src/Button.ts ButtonProps
npx oxc-ts-docgen src/Button.ts ButtonProps --config docgen.config.json
```

The CLI prints `DocSchema` JSON and supports serializable config options such as
`include`, `exclude`, `ignoreTypes`, `maxDepth`, `externalTypes`, and
`tsconfig`.

Options may appear before or after the two positional arguments and accept
either `--name value` or `--name=value`. Run `oxc-ts-docgen --help` for the full
list. Unknown options, missing values, and invalid `--max-depth` or
`--external-types` values fail with `[invalid-arguments]`; unreadable or invalid
config files fail with `[invalid-configuration]`. Both exit with code 1; excluded
files, unresolved types, and `--fail-on-diagnostics` failures exit with code 2.

`include` and `exclude` are positive standard glob patterns supporting braces,
character classes, extglobs, `?`, `*`, and `**`; use `exclude` instead of a
leading negation. Scans include hidden sources, skip `.git`, `node_modules`,
`.d.ts` files, and directory symlinks, and fail explicitly when the project root
cannot be read. An empty `include` list includes every `.ts` and `.tsx` source.

## Requirements

Published packages support Node.js >=22.13.0 and ESM-first projects. CommonJS
entry points are also emitted for tooling that still requires them.

See the [repository README](https://github.com/EliteUser/oxc-ts-docgen#readme)
for the full schema, configuration, hybrid fallback troubleshooting, and
resolution behavior reference. Report problems in the
[issue tracker](https://github.com/EliteUser/oxc-ts-docgen/issues).
