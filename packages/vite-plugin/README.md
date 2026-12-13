# @synthfall/typescript-docgen-vite

Vite adapter for `typescript-docgen`. It finds supported `getDocs()` calls in Vite
modules and replaces them with structured `DocSchema` JSON for the requested
TypeScript type.

Use this package when your docs UI runs inside a Vite app and you want
compile-time type metadata with dev-server invalidation.

## Install

```bash
pnpm add -D @synthfall/typescript-docgen @synthfall/typescript-docgen-vite
```

Install both packages directly. Your application source imports `getDocs()` from
`@synthfall/typescript-docgen`, while this package provides the Vite transform.

## Configure Vite

```typescript
// vite.config.ts

import { docgenPlugin } from "@synthfall/typescript-docgen-vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    docgenPlugin({
      externalTypes: "reference",
      tsconfig: "./tsconfig.json",
    }),
  ],
});
```

Then call `getDocs()` in application code:

```typescript
import { getDocs } from "@synthfall/typescript-docgen";

import type { ButtonProps } from "./Button";

const docs = getDocs<ButtonProps>();
```

Vue SFC consumers are supported in inline `<script>` and
`<script setup lang="ts">` blocks, including calls in both blocks of one SFC:

```vue
<script setup lang="ts">
import { getDocs } from "@synthfall/typescript-docgen";

import type { ButtonProps } from "./button";

const docs = getDocs<ButtonProps>();
</script>
```

The adapter uses Vue's SFC descriptor parser to locate script content, so
commented tags and quoted tag attributes do not affect transforms. Inline
schemas preserve documentation containing text such as `</script>`.

The plugin resolves the requested type, generates a `DocSchema`, and compiles
the call away. Imported generic targets and object/batch targets must resolve
to exported TypeScript module symbols; private declarations are not compiled
through a lookup by name. In dev mode unresolved calls are preserved with watch
dependencies when possible so HMR can recover when types appear later. In build
mode unresolved calls fail with diagnostics.

Generic calls use the type binding at each call site. A nested type alias or
type parameter that shadows an imported type remains unresolved and fails a
production build. Development HMR also recovers object and batch targets after
a missing relative file or directory index is created.

Keep documented targets in `.ts` / `.tsx` modules, or use object and batch
targets that point at exported TypeScript symbols. Same-file type declarations
inside `.vue` files are not supported as targets yet.

## Supported Call Forms

```typescript
const docs = getDocs<ButtonProps>();

const byPath = getDocs({
  path: "./Button",
  symbol: "ButtonProps",
});

const registry = getDocs([
  {
    id: "button-props",
    path: "./Button",
    symbol: "ButtonProps",
  },
]);
```

Inline type expressions are intentionally unsupported. Name the type first, then
call `getDocs<Name>()`.

## Source Paths

Every `filePath` in a compiled schema is relative to the Vite root and uses `/`, so
the output does not contain the build machine's directories. A file outside the root
starts with `../`; on Windows a file on another drive keeps its absolute path. The
Node API and the CLI return absolute paths.

## Options

`docgenPlugin()` accepts the core docgen config plus Vite adapter options:

```typescript
docgenPlugin({
  presets: ["typescript", "react", "dom"],
  externalTypes: "reference",
  outputMode: "inline",
});
```

Vue projects usually do not need a Vue-specific preset when documenting explicit
project-owned prop types: presets only cover types declared in the TypeScript
library files and the React packages, so project types named like React or DOM
types are still documented. Set `presets: ["typescript", "dom"]` to opt out of
the default React preset entirely.

- `outputMode` controls whether schemas are emitted inline or through virtual
  modules: `inline` or `virtual`.
- `cache` (default `true`) keeps schemas in Vite's `cacheDir` between dev server
  runs, so a schema whose files did not change is served without loading
  TypeScript. Only `vite serve` uses it, and only in a project with a lockfile.
  Set `cache: false` when `propFilter` or `tags` read values from outside their
  own code.

See the [repository README](https://github.com/EliteUser/typescript-docgen#readme)
for the full configuration and schema reference.

## Troubleshooting

Warnings about unresolved targets usually mean the type is not exported or the
target module cannot be resolved from the consumer file. Dev mode keeps the
original `getDocs()` call in place for recoverable cases and watches the target
module or traversed re-export files. Build mode fails so incomplete schemas are not
shipped.

Two cases need a manual step:

- **A schema shows old types after a package is installed or updated.** Restart the dev
  server. It rereads packages by itself only when the lockfile is inside the Vite root
  and `cache` is on. In a monorepo the lockfile is usually above the root.
- **`vite build --watch` does not rebuild after a missing target file is created.** Save
  the file that calls `getDocs()`. The dev server recovers without this.

## Requirements

Published packages support Node.js >=22.13.0. The Vite plugin declares support
for Vite 7 and 8 through its peer dependency range.

Report adapter problems in the
[issue tracker](https://github.com/EliteUser/typescript-docgen/issues).
