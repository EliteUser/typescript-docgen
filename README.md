# typescript-docgen

Structured TypeScript metadata for custom docs UIs in Vite apps.

```ts
import { getDocs } from "@synthfall/typescript-docgen";

import type { ButtonProps } from "./button";

const docs = getDocs<ButtonProps>();
```

`typescript-docgen` turns explicit TypeScript type requests into predictable JSON.
You bring the UI: prop tables, token browsers, config editors, design-system
docs, or any other screen that needs type metadata.

It is not a documentation website generator. It does not replace TypeDoc, API
Extractor, Storybook, or React docgen.

## When To Use It

Use `typescript-docgen` when you want to:

- document one chosen TypeScript type inside a Vite app;
- render the result with your own UI components;
- keep documentation data close to source code;
- support interfaces, type aliases, enums, function types, utility-composed
  props, design tokens, config schemas, and domain models.

## Install

```bash
pnpm add -D @synthfall/typescript-docgen @synthfall/typescript-docgen-vite
```

Application code imports `getDocs()` from `@synthfall/typescript-docgen`. The Vite
plugin replaces those calls at build time.

Published packages support Node.js >=22.13.0.

## Vite Setup

```ts
// vite.config.ts

import { docgenPlugin } from "@synthfall/typescript-docgen-vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    docgenPlugin({
      tsconfig: "./tsconfig.json",
    }),
  ],
});
```

## Basic Usage

Create or export the type you want to document:

```ts
// button.ts
export type ButtonProps = {
  /**
   * Text shown inside the button.
   */
  label: string;

  /**
   * Visual style.
   */
  variant?: "primary" | "secondary";

  /**
   * Called when the user activates the button.
   */
  onClick?: () => void;
};
```

Ask for metadata from app code:

```ts
// docs.ts
import { getDocs } from "@synthfall/typescript-docgen";

import type { ButtonProps } from "./button";

export const buttonDocs = getDocs<ButtonProps>();
```

During Vite transform, the call is replaced with JSON like this:

```ts
{
  version: 1,
  entries: [
    {
      name: "ButtonProps",
      kind: "typeAlias",
      properties: [
        {
          name: "label",
          optional: false,
          description: "Text shown inside the button.",
          type: { kind: "primitive", name: "string" }
        }
      ]
    }
  ]
}
```

## Target Forms

Generic form for imported or local named types:

```ts
const docs = getDocs<ButtonProps>();
```

Object form when you want to point at a file and symbol:

```ts
const docs = getDocs({
  path: "./button",
  symbol: "ButtonProps",
});
```

Batch form when you want several docs records and your own metadata:

```ts
const examples = getDocs([
  { id: "button", title: "Button", path: "./button", symbol: "ButtonProps" },
] as const);
```

Batch output preserves your metadata, removes compile-only `path` and `symbol`,
and adds `docs`, which replaces a `docs` field of your own.

## Important Rules

Generic targets should be named type references. If the type is complex, name it
first:

```ts
type PublicButtonProps = Required<ButtonProps>;

const docs = getDocs<PublicButtonProps>();
```

Object and batch targets must be statically readable. Inline literals,
top-level const registries, `as const`, and `satisfies` wrappers are supported.
Runtime values, computed keys, spreads, and imported registries are not.

Imported targets must be exported from their source module. In development,
recoverable unresolved calls stay in place so HMR can recover. In production
builds, unresolved targets fail the build.
Generic targets shadowed by a nested type declaration remain unresolved; use a
module-level named type for compile-time generation. Creating a previously
missing relative object or batch target also triggers development recovery.

## Vue SFC Usage

The Vite plugin supports inline `<script>` and
`<script setup lang="ts">` blocks.

```vue
<script setup lang="ts">
import { getDocs } from "@synthfall/typescript-docgen";

import type { ButtonProps } from "./button";

const docs = getDocs<ButtonProps>();
</script>
```

For best results, keep documented types in exported `.ts` or `.tsx` modules.
Same-file `.vue` type declarations are not supported as source targets yet.

## Build Your Own Table

A schema has everything a props table with type popovers needs:

| Field            | Contents                                                                            |
| ---------------- | ----------------------------------------------------------------------------------- |
| `entries[0]`     | The requested type                                                                  |
| `related`        | Every project type reachable from it through references; omitted when there is none |
| `properties`     | Table rows of an entry: object properties or enum members                           |
| `type`           | The entry's type as an expression, such as a union of references                    |
| `typeParameters` | Generic parameters with their `constraint` and `default`                            |
| `kind` of a type | What to render: `primitive`, `literal`, `reference`, `union`, `function`, …         |

Take rows from `properties`. An entry without them, such as `type Size = "s" | "m"`
or `type Ids = string[]`, is described by `type` alone.

### Link Types

A `reference` names a type instead of expanding it. Its `target` leads to the entry
to show in a popover. Match both `name` and `filePath`, because two files can declare
types with the same name, and search `entries` too, because a type can refer to itself:

```ts
import type { DocEntry, DocSchema, DocType } from "@synthfall/typescript-docgen";

export const findEntry = (schema: DocSchema, type: DocType): DocEntry | undefined => {
  const target = type.kind === "reference" ? type.target : undefined;

  return (
    target &&
    [...schema.entries, ...(schema.related ?? [])].find(
      (entry) => entry.name === target.name && entry.source.filePath === target.filePath,
    )
  );
};
```

For `size?: ButtonSize` the property holds
`{ kind: "reference", name: "ButtonSize", target: { … } }`, and `findEntry()` returns the
`ButtonSize` entry with its literals.

- A reference without an entry is plain text: a type parameter such as `T`, or a type
  from a library, such as `Date` or `ReactNode`.
- Types can form a cycle, such as a `MenuItem` with `children?: MenuItem[]`. Render a
  linked entry only when the user opens it, not while rendering the table.
- `description`, `tags`, and `defaultValue` come from source comments. Render them as text;
  if you render them as HTML or Markdown, sanitize the result.

### Show Union Variants

For a union of object types, `properties` is one merged table: a property missing from
some variant is optional, and its type joins the types of all variants. Offer separate
tables only when every member points to a distinct named object with visible properties
and the declaration can be shown without substituting type arguments.

```ts
// type Props = Single | Many
export const getVariants = (schema: DocSchema): DocEntry[] => {
  const { type } = schema.entries[0];

  if (type.kind !== "union" || type.members.length < 2) {
    return [];
  }

  const variants = new Set<DocEntry>();

  for (const member of type.members) {
    if (member.kind !== "reference" || !member.target || member.typeArguments?.length) {
      return [];
    }

    const entry = findEntry(schema, member);

    if (
      !entry ||
      entry.kind === "enum" ||
      !entry.properties.length ||
      entry.typeParameters.length ||
      variants.has(entry)
    ) {
      return [];
    }

    variants.add(entry);
  }

  return [...variants];
};
```

For `Box<string> | Box<number>`, keep the merged table and render both references
with their type arguments. Both links lead to the same `Box<T>` declaration.
If two different files declare `Item`, include the file paths in the tab labels.

A union inside an intersection, `Base & (Single | Many)`, gives only the merged table.
When its properties depend on each other, say so in their JSDoc.

The [playground](packages/playground/src/components) has a complete React example with
nested popovers.

## Programmatic API

Use the core package directly outside the Vite transform:

```ts
import { generateDocs } from "@synthfall/typescript-docgen";

const schema = generateDocs({
  filePath: "src/button.ts",
  typeName: "ButtonProps",
  config: {
    externalTypes: "reference",
  },
});
```

The package also exports schema/config types, preset names,
`generateDocsFromSource()`, and `generateDocsResultFromSource()` for a JSON-safe
result containing `schema`, `dependencies`, and `diagnostics`. `dependencies` also
lists files that do not exist: creating one would change where an import leads.

File-based `generateDocs()` and the CLI return absolute source paths. With either
string API, omitting `fileName` can give you `anonymous.ts` for the declaration and
an absolute path for its properties. Pass an absolute `fileName` for consistent paths.

Each of these calls builds a TypeScript program of its own; only the TypeScript
library files stay parsed between calls. A tool that asks for many types of one
project, or keeps them up to date, should use `DocgenProject`.

## CLI

```bash
npx typescript-docgen src/button.ts ButtonProps
npx typescript-docgen src/button.ts ButtonProps --config docgen.config.json
```

The CLI prints `DocSchema` JSON.

Options may appear before or after the two positional arguments and accept
either `--name value` or `--name=value`. Run `typescript-docgen --help` for the full
list. Unknown options, missing values, and invalid `--max-depth` or
`--external-types` values fail with `[invalid-arguments]`; unreadable or invalid
config files fail with `[invalid-configuration]`. Both exit with code 1; unresolved
types, and `--fail-on-diagnostics` failures exit with code 2.

## Configuration

```ts
docgenPlugin({
  presets: ["typescript", "react", "dom"],
  ignoreTypes: ["ReactNode"],
  maxDepth: 3,
  tsconfig: "./tsconfig.json",
  externalTypes: "reference",
  outputMode: "inline",
});
```

Common options:

- `presets`: built-in TypeScript, React, and DOM policies, chosen by where a type is
  declared: `typescript` covers the TypeScript library files, `dom` the DOM library
  files, and `react` the `react` and `@types/react` packages, HTML attribute and
  ARIA interfaces included. Their types stay opaque references even when
  `externalTypes` is `resolve`, and with `react` a `React.`-qualified name shows
  unqualified. A project type with the same name, or a type that does not
  resolve, is not covered.
- `ignoreTypes`: type names to keep out of expanded output, matched by name wherever
  they are declared: the declared name, a qualified one, or the name an import
  gives the type. An ignored type hides the properties it declares itself, not the
  ones it inherits.
- `maxDepth`: how deep nested anonymous objects expand; a deeper one shows as text.
  Named types stay references at any depth.
- `tsconfig`: TypeScript project config for module and semantic resolution.
- `externalTypes`: `ignore`, `reference`, or `resolve`. Properties inherited from an
  installed package show only with `resolve`, unless a preset covers them. The ones
  you include by name show with `reference` too, whatever the presets: keys written in
  `Pick<AriaAttributes, "aria-label">`, directly, through an alias, or as an argument of a
  generic alias, and `children` of React's `PropsWithChildren`. Computed keys such as
  `keyof T` do not count as named, also in a `Pick` from `PropsWithChildren`. In a
  union such a property is described by every branch that has it.
- `outputMode`: `inline` or `virtual`.
- `cache`: keep schemas in Vite's `cacheDir` between dev server runs (default
  `true`). See [Dev Server Cache](#dev-server-cache).
- `tags`: custom JSDoc tag parsers keyed by tag name.
- `propFilter`: final callback for including or excluding properties.
- `skipPropsWithName`: property names to omit.
- `skipPropsWithoutDoc`: omit properties without descriptions or tags.
- `skipPropsFromExternalFiles`: omit properties declared in installed packages (`node_modules`).

Property filtering is recursive: the built-in `skipProps*` rules and `propFilter`
apply to every nested object property in arrays, tuples, functions, mappings,
conditionals, references, and other schema containers. For nested callback calls,
`ownerName` and `ownerKind` identify the top-level documented entry. A nested
property always reports `inherited: false`; `sourceFile` and `external` continue
to describe the property itself.

A file is documented when a `getDocs()` call or a generation API asks for one of
its types: nothing scans the project. JSDoc follows TypeScript, so a comment on
the same line as the previous token (`{ /** docs */ a: string }`) is not attached
to `a`; put it on its own line.

The schema keeps the element types of tuples and arrays, not their labels or
modifiers: tuple element names and `?` are dropped, and `readonly T[]` and
`ReadonlyArray<T>` read as `T[]`.

## Dev Server Cache

`vite serve` keeps the schemas it built in `node_modules/.vite/typescript-docgen`
(under Vite's `cacheDir`). The next dev server serves a schema whose files did
not change without loading TypeScript, so its first page opens as fast as a page
without `getDocs()`. The first edit that reaches a restored schema loads
TypeScript, which costs what a cold start does.

- Only `vite serve` uses the cache. `vite build` neither reads nor writes it, and
  `vite build --watch` keeps its project in memory between rebuilds.
- The cache is written only in a project with a package manager lockfile, and only
  successful schemas are kept.
- A changed tsconfig, lockfile, or file with global declarations discards the whole
  cache; a changed source file discards the schemas that depend on it. When the
  lockfile is inside the Vite root, its change while the server runs also rebuilds
  every schema, so packages installed meanwhile are read again. Otherwise, as in most
  monorepos, restart the server after installing packages.
- A file is considered unchanged while its size and modification time are; when
  they differ, its content decides.
- `propFilter` and `tags` are keyed by their source text. Values they read from
  outside, such as an imported list, are not: after changing one, delete the
  cache directory or set `cache: false`.

## How It Works

```txt
OXC finds getDocs() calls and rewrites them.
The TypeScript checker resolves the types they ask for.
Docgen turns the result into one JSON schema.
```

Your UI only consumes `DocSchema`.

## More Documentation

- [GitHub repository](https://github.com/EliteUser/typescript-docgen)
- [Issue tracker](https://github.com/EliteUser/typescript-docgen/issues)
- [Architecture overview](docs/architecture.md)
- [Architecture deep dive](docs/architecture-deep-dive.md)

## Release Process

Changesets manages the two packages as a fixed release group. Every pull request
and branch push, including `master`, runs verification, dependency security,
performance budgets, release artifact checks, and the Node 22.13/Vite 7–8
compatibility matrix. After those checks pass on `master`, Changesets opens a
version pull request. After it merges and checks pass again, GitHub Actions
publishes both packages directly to npm using Trusted Publishing (OIDC).

Workspace development uses Corepack with pnpm 12.18.0. `pnpm typecheck` covers
production code, tests, benchmarks, and performance checks. Package builds use
TypeScript 6 for semantic analysis and generate ESM entries.

## License

MIT
