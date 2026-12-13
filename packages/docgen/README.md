# @synthfall/typescript-docgen

Core package for `typescript-docgen`. It provides the structured doc schema,
programmatic generation APIs, the `getDocs()` runtime stub used by bundler
adapters, and the `typescript-docgen` CLI.

Use this package directly when you want to generate documentation metadata from
Node.js, build a custom adapter, or import `getDocs()` in Vite application
source.

## Install

```bash
pnpm add @synthfall/typescript-docgen
```

For Vite projects, install this package directly alongside the Vite adapter:

```bash
pnpm add -D @synthfall/typescript-docgen @synthfall/typescript-docgen-vite
```

`@synthfall/typescript-docgen-vite` depends on this package internally, but strict
package managers still require `@synthfall/typescript-docgen` to be a direct
dependency when your source imports `getDocs()`.

## Programmatic API

```typescript
import { generateDocs } from "@synthfall/typescript-docgen";

const schema = generateDocs({
  filePath: "src/Button.ts",
  typeName: "ButtonProps",
  config: {
    externalTypes: "reference",
  },
});
```

`generateDocs()` returns a `DocSchema` for one requested type and builds a
TypeScript program for it; only the TypeScript library files stay parsed between
calls. The package also
exports schema/config types, `generateDocsFromSource()`,
`generateDocsResultFromSource()` for a JSON-safe result containing the schema,
diagnostics, and dependencies, including missing files whose creation would
change where an import leads, and `DocgenProject` for official adapter
integrations. Adapters use `getSchemaBuildResult()` to read cached results and
`refreshFile()` to atomically refresh source or TypeScript configuration files.
After a source edit, its `affectedKeys` lists the schemas whose result changed and
the previous targets of `resolveImportedType()` calls that now resolve elsewhere or
not at all; an edit that changes neither reports none. A configuration refresh
reports every type requested so far.
With `cacheDir`, a `DocgenProject` keeps successful results there between runs
and serves those whose files did not change without loading TypeScript; nothing
is written outside a project with a package manager lockfile.
Every type requested so far, including explicit `.d.ts` targets, is rebuilt when
tracked tsconfig files change.
Adapters can query `resolveImportedType()`. It returns the declaration and the
files whose creation or change can move it, or a failure status with the files
whose creation or change can make the type resolvable.
Default-only declarations are available through `default`, but not through a named import or `export *`.

## Vite Runtime Stub

Application code imports `getDocs()` from this package:

```typescript
import { getDocs } from "@synthfall/typescript-docgen";

import type { ButtonProps } from "./Button";

const docs = getDocs<ButtonProps>();
```

`getDocs()` is intentionally a compile-time API. It must be transformed by
`@synthfall/typescript-docgen-vite`; calling it at runtime throws an error that points
to the missing Vite configuration.

## CLI

```bash
npx typescript-docgen src/Button.ts ButtonProps
npx typescript-docgen src/Button.ts ButtonProps --config docgen.config.json
```

The CLI prints `DocSchema` JSON and supports serializable config options such as
`ignoreTypes`, `maxDepth`, `externalTypes`, and
`tsconfig`.

Options may appear before or after the two positional arguments and accept
either `--name value` or `--name=value`. Run `typescript-docgen --help` for the full
list. Unknown options, missing values, and invalid `--max-depth` or
`--external-types` values fail with `[invalid-arguments]`; unreadable or invalid
config files fail with `[invalid-configuration]`. Both exit with code 1; unresolved
types, and `--fail-on-diagnostics` failures exit with code 2.

## Requirements

Published packages support Node.js >=22.13.0 and ship ESM only. `require()` works
too, because Node.js loads ES modules through it. TypeScript accepts such an import
in a CommonJS file with `module` set to `node20`, `nodenext`, or `preserve`, but not
with `node16` or `node18`.

See the [repository README](https://github.com/EliteUser/typescript-docgen#readme)
for the full schema, configuration, and resolution behavior reference. Report problems in the
[issue tracker](https://github.com/EliteUser/typescript-docgen/issues).
