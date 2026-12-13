import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { DocgenConfig, DocgenPresetName } from "../../src/index";

import {
  DEFAULT_CONFIG,
  generateDocs,
  generateDocsFromSource,
  resolveConfig,
} from "../../src/index";
import { writeProject } from "../support/project.test-utils";

const reactPackage = (types: string): Record<string, string> => {
  return {
    "node_modules/react/package.json": JSON.stringify({
      name: "react",
      types: "index.d.ts",
    }),
    "node_modules/react/index.d.ts": types,
  };
};

const REACT_TYPES = `
  export type ReactNode = string | number | null
  export interface AriaAttributes { 'aria-hidden'?: boolean; 'aria-label'?: string }
  export interface HTMLAttributes<T> extends AriaAttributes {
    children?: ReactNode
    id?: string
    onClick?: (event: T) => void
  }
  export type LabelProps = Pick<AriaAttributes, 'aria-label'>
  export type PropsWithChildren<P = unknown> = P & { children?: ReactNode }
`;

const targetNames = (declarations: string, config: Partial<DocgenConfig> = {}): string[] => {
  const root = writeProject({
    ...reactPackage(REACT_TYPES),
    "target.ts": [
      "import type * as React from 'react'",
      "import type { AriaAttributes, HTMLAttributes, LabelProps, PropsWithChildren } from 'react'",
      "import type { AriaAttributes as Aria, PropsWithChildren as WithKids } from 'react'",
      declarations,
    ].join("\n"),
  });
  const schema = generateDocs({
    filePath: join(root, "target.ts"),
    typeName: "Target",
    config,
  });

  return schema.entries[0].properties.map((property) => property.name).sort();
};

describe("[Config] Presets", () => {
  it("Expands project types named like types of a preset", () => {
    const schema = generateDocsFromSource({
      source:
        "export interface Node { label: string }\nexport interface TreeProps extends Node { root: Node; children: ReactNode }",
      typeName: "TreeProps",
    });
    const entry = schema.entries[0];

    expect(entry.properties.map((property) => property.name)).toEqual([
      "label",
      "root",
      "children",
    ]);
    expect(entry.heritage).toBeUndefined();
    expect(schema.related?.map((related) => related.name)).toEqual(["Node"]);
    expect(entry.properties[2].type).toEqual({
      kind: "reference",
      name: "ReactNode",
    });
  });

  it("Applies TypeScript, React, and DOM presets by default without listing them as ignoreTypes", () => {
    const config = resolveConfig({ ignoreTypes: ["ProjectOpaque", "ProjectOpaque"] });

    expect(config.presets).toEqual(["typescript", "react", "dom"]);
    expect(config.ignoreTypes).toEqual(["ProjectOpaque"]);
  });

  it("Canonicalizes selected preset order", () => {
    expect(resolveConfig({ presets: ["dom", "typescript", "dom"] }).presets).toEqual([
      "typescript",
      "dom",
    ]);
  });

  it("Rejects unknown preset names with a focused config error", () => {
    expect(() => resolveConfig({ presets: ["vue"] as unknown as ["typescript"] })).toThrow(
      'Invalid docgen config preset "vue"',
    );
  });

  it("Keeps unresolved preset types opaque", () => {
    const result = generateDocsFromSource({
      source: `
        interface PublicProps {
          children?: ReactNode
          attributes?: React.HTMLAttributes<HTMLElement>
          load?: Promise<string>
        }
      `,
      typeName: "PublicProps",
      fileName: "preset-unresolved.ts",
    });

    expect(result.entries[0].properties.map((prop) => prop.type)).toEqual([
      {
        kind: "reference",
        name: "ReactNode",
      },
      {
        kind: "reference",
        name: "HTMLAttributes",
        typeArguments: [
          {
            kind: "reference",
            name: "HTMLElement",
          },
        ],
      },
      {
        kind: "reference",
        name: "Promise",
        typeArguments: [
          {
            kind: "primitive",
            name: "string",
          },
        ],
      },
    ]);
    expect(result.related).toEqual([]);
  });

  it.each([
    {
      name: "static",
      source: `
        type ReactNode = string | number | null

        interface PublicProps {
          /** Rendered content. */
          content?: ReactNode
        }
      `,
    },
    {
      name: "semantic",
      source: `
        type ReactNode = string | number | null

        type NativeProps<T extends true> = T extends true
          ? {
              /** Rendered content. */
              content?: ReactNode
            }
          : never

        type PublicProps = NativeProps<true>
      `,
    },
  ])("Documents project types that share a preset name in $name output", ({ name, source }) => {
    const fileName = `preset-project-${name}.ts`;
    const documented = generateDocsFromSource({
      source,
      typeName: "PublicProps",
      fileName,
    });
    const ignored = generateDocsFromSource({
      source,
      typeName: "PublicProps",
      fileName,
      config: { ignoreTypes: ["ReactNode"] },
    });

    expect(documented.entries[0].properties[0].type).toEqual({
      kind: "reference",
      name: "ReactNode",
      target: {
        filePath: fileName,
        name: "ReactNode",
      },
    });
    expect(documented.related?.map((entry) => entry.name)).toEqual(["ReactNode"]);
    expect(ignored.entries[0].properties[0].type).toEqual({
      kind: "reference",
      name: "ReactNode",
    });
    expect(ignored.related).toEqual([]);
  });

  /*
   * Presets match by where a type is declared, so every type of the React package stays opaque, not
   * only the ones a name list used to cover.
   */
  it("Resolves props of a React helper only without the react preset", () => {
    const root = writeProject(
      reactPackage(`
        export interface AnchorProps {
          /** Link target URL. */
          href?: string
          /** Browser target. */
          target?: '_blank' | '_self'
        }

        export type ComponentPropsWithoutRef<T extends 'a' | 'button'> = T extends 'a'
          ? AnchorProps
          : { disabled?: boolean }
      `),
    );

    const filePath = join(root, "link.ts");
    writeFileSync(
      filePath,
      `
        import * as React from 'react'

        export type LinkProps = {
          /** Accessible label. */
          label: string
        } & React.ComponentPropsWithoutRef<'a'>
      `,
    );

    const names = (presets?: DocgenPresetName[]) => {
      return generateDocs({
        filePath,
        typeName: "LinkProps",
        config: {
          externalTypes: "resolve",
          presets,
        },
      }).entries[0].properties.map((prop) => prop.name);
    };

    expect(names()).toEqual(["label"]);
    expect(names(["typescript", "dom"])).toEqual(["label", "href", "target"]);
  });

  it.each([
    [
      "react",
      "import type { Extra } from 'react'\nexport interface Target extends Extra {",
      "extra",
    ],
    ["dom", "export interface Target extends HTMLElement {", "title"],
    ["typescript", "export interface Target extends Array<string> {", "length"],
  ] as const)(
    "Hides what the %s preset declares when external types resolve",
    (preset, head, hidden) => {
      const root = writeProject({
        "node_modules/@types/react/package.json": JSON.stringify({
          name: "@types/react",
          types: "index.d.ts",
        }),
        "node_modules/@types/react/index.d.ts": "export interface Extra { extra?: string }",
        "tsconfig.json": JSON.stringify({ compilerOptions: { lib: ["ES2023", "DOM"] } }),
        "target.ts": `${head}\n  own: string\n}\n`,
      });
      const names = (presets: DocgenPresetName[]) => {
        return generateDocs({
          filePath: join(root, "target.ts"),
          typeName: "Target",
          config: {
            externalTypes: "resolve",
            presets,
          },
        }).entries[0].properties.map((prop) => prop.name);
      };

      expect(names(["typescript", "react", "dom"])).toEqual(["own"]);
      expect(names(DEFAULT_CONFIG.presets.filter((name) => name !== preset))).toContain(hidden);
    },
  );

  it("Reports a parent from the React package as ignored", () => {
    const root = writeProject({
      ...reactPackage("export interface ButtonHTMLAttributes { disabled?: boolean }"),
      "button.ts":
        "import type { ButtonHTMLAttributes } from 'react'\nexport interface ButtonProps extends ButtonHTMLAttributes { label: string }\n",
    });
    const reasons = (presets?: DocgenPresetName[]) => {
      return generateDocs({
        filePath: join(root, "button.ts"),
        typeName: "ButtonProps",
        config: { presets },
      }).entries[0].heritage?.map(({ reason }) => reason);
    };

    expect(reasons()).toEqual(["ignored"]);
    expect(reasons(["typescript"])).toEqual(["externalReference"]);
  });

  it("Shows any React-qualified name without a target unqualified", () => {
    const result = generateDocsFromSource({
      source: "interface PublicProps { element?: React.JSX.Element; handler?: React.UnlistedType }",
      typeName: "PublicProps",
      fileName: "preset-alias.ts",
    });

    expect(result.entries[0].properties.map((prop) => prop.type)).toEqual([
      {
        kind: "reference",
        name: "JSX.Element",
      },
      {
        kind: "reference",
        name: "UnlistedType",
      },
    ]);
  });

  it("Keeps authored display aliases when the checker resolves polymorphic props", () => {
    const root = writeProject(
      reactPackage(`
        export interface ReactElement<P = unknown, T = unknown> {
          props: P
          type: T
        }
        export type ReactNode =
          | null
          | string
          | number
          | bigint
          | boolean
          | ReactElement<unknown, string>
          | Iterable<ReactNode>
          | Promise<ReactNode>

        export interface CSSProperties {
          color?: string
        }
        export interface AnchorProps {
          href?: string
          target?: '_blank' | '_self'
        }
        export interface ButtonProps {
          disabled?: boolean
        }
        export namespace JSX {
          export interface IntrinsicElements {
            a: AnchorProps
            button: ButtonProps
          }
        }
        export type ElementType = keyof JSX.IntrinsicElements
        export type ComponentPropsWithoutRef<T extends ElementType> = JSX.IntrinsicElements[T]
      `),
    );

    const sharedFile = join(root, "shared.ts");
    writeFileSync(
      sharedFile,
      `
        import type {
          ComponentPropsWithoutRef,
          CSSProperties,
          ElementType,
          JSX,
          ReactNode,
        } from 'react'

        export type DOMProps = {
          /** HTML style attribute. */
          style?: CSSProperties
          /** HTML class attribute. */
          className?: string
        }

        export type FieldLabelProps = {
          /** Slot rendered at the end of the label. */
          endSlot?: ReactNode
        }

        export type FieldBaseProps = {
          /** Slot rendered at the end of the field label. */
          labelEndSlot?: FieldLabelProps['endSlot']
        }

        export type PolymorphicComponentProps<
          BaseProps extends object,
          T extends ElementType = keyof JSX.IntrinsicElements,
        > = BaseProps & {
          /** Rendered tag override. */
          as?: T
        } & Omit<ComponentPropsWithoutRef<T>, keyof BaseProps | 'as'>
      `,
    );

    const linkFile = join(root, "link.ts");
    writeFileSync(
      linkFile,
      `
        import type { ReactNode } from 'react'
        import type { DOMProps, FieldBaseProps, PolymorphicComponentProps } from './shared'

        export type LinkSize = 'l' | 'm' | 's'
        export type LinkVariant = 'primary' | 'secondary'
        export type LinkComponent = 'a' | 'button'

        type LinkBaseProps = DOMProps & Pick<FieldBaseProps, 'labelEndSlot'> & {
          /** Whether the link is disabled. */
          disabled?: boolean
          /** Link size. */
          size?: LinkSize
          /** Link variant. */
          variant?: LinkVariant
        }

        type LinkIconsProps =
          | {
              /** Inner content. */
              children: ReactNode
              /** Icon before the link. */
              startIcon?: ReactNode
              /** Icon after the link. */
              endIcon?: never
            }
          | {
              /** Inner content. */
              children: ReactNode
              startIcon?: never
              endIcon?: ReactNode
            }

        export type LinkInternalProps = LinkBaseProps & LinkIconsProps

        export type LinkProps<T extends LinkComponent = 'a'> =
          PolymorphicComponentProps<LinkInternalProps, T>
      `,
    );

    const result = generateDocs({
      filePath: linkFile,
      typeName: "LinkProps",
    });
    const byName = new Map(result.entries[0].properties.map((prop) => [prop.name, prop]));

    expect(byName.get("children")?.type).toEqual({
      kind: "reference",
      name: "ReactNode",
    });
    expect(byName.get("startIcon")?.type).toEqual({
      kind: "reference",
      name: "ReactNode",
    });
    expect(byName.get("endIcon")?.type).toEqual({
      kind: "reference",
      name: "ReactNode",
    });
    expect(byName.get("disabled")?.type).toEqual({
      kind: "primitive",
      name: "boolean",
    });
    expect(byName.get("labelEndSlot")?.type).toEqual({
      kind: "reference",
      name: "ReactNode",
    });
    expect(byName.get("style")?.type).toEqual({
      kind: "reference",
      name: "CSSProperties",
    });

    expect(byName.get("size")?.type).toMatchObject({
      kind: "reference",
      name: "LinkSize",
      target: {
        name: "LinkSize",
        filePath: linkFile.replace(/\\/g, "/"),
      },
    });
    expect(byName.get("variant")?.type).toMatchObject({
      kind: "reference",
      name: "LinkVariant",
      target: {
        name: "LinkVariant",
        filePath: linkFile.replace(/\\/g, "/"),
      },
    });

    expect(result.related?.map((entry) => entry.name).sort()).toEqual([
      "LinkComponent",
      "LinkSize",
      "LinkVariant",
    ]);
  });

  it("Keeps imported Omit heritage props next to native attributes", () => {
    const root = writeProject(
      reactPackage(`
        export type ReactNode = string | number | null
        export interface TextareaHTMLAttributes<T> {
          /** Native row count. */
          rows?: number
          value?: string
          onChange?: (event: T) => void
        }
      `),
    );

    const sharedFile = join(root, "shared.ts");
    writeFileSync(
      sharedFile,
      `
        import type { ReactNode } from 'react'

        export type DOMProps = {
          /** HTML class attribute. */
          className?: string
        }

        export type FieldLabelProps = {
          /** Slot rendered at the end of the label. */
          endSlot?: ReactNode
        }

        export type FieldSize = 's' | 'm'

        export type FieldBaseProps = DOMProps & {
          /** Slot rendered at the end of the field label. */
          labelEndSlot?: FieldLabelProps['endSlot']
          /** Field size. */
          size?: FieldSize
          /** Disabled state. */
          disabled?: boolean
        }
      `,
    );

    const componentFile = join(root, "component.ts");
    writeFileSync(
      componentFile,
      `
        import type { ReactNode, TextareaHTMLAttributes } from 'react'
        import type { DOMProps, FieldBaseProps } from './shared'

        export interface NativeControlProps
          extends
            DOMProps,
            Omit<FieldBaseProps, 'size'>,
            Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> {
          /** Controlled text value. */
          value?: string
          /** Extra trailing slot. */
          endSlot?: ReactNode
        }
      `,
    );

    const result = generateDocs({
      filePath: componentFile,
      typeName: "NativeControlProps",
    });
    const byName = new Map(result.entries[0].properties.map((prop) => [prop.name, prop]));

    expect(byName.get("labelEndSlot")?.type).toEqual({
      kind: "reference",
      name: "ReactNode",
    });
    expect(byName.get("labelEndSlot")?.description).toBe(
      "Slot rendered at the end of the field label.",
    );
    expect(byName.get("disabled")?.type).toEqual({
      kind: "primitive",
      name: "boolean",
    });
    expect(byName.has("size")).toBe(false);
    expect(byName.has("rows")).toBe(false);
  });

  it.each([
    ["Pick", "type Target = Pick<AriaAttributes, 'aria-label'> & { own: 1 }", ["aria-label"]],
    [
      "Pick with aliased keys",
      "type Keys = 'aria-label' | ('id')\ntype Target = Pick<HTMLAttributes<Element>, Keys> & { own: 1 }",
      ["aria-label", "id"],
    ],
    [
      "Pick next to a mass key set",
      "type Target = Pick<HTMLAttributes<Element>, keyof AriaAttributes | 'id'> & { own: 1 }",
      ["id"],
    ],
    [
      "Pick inside other utilities of a parent",
      "type Base = Readonly<Partial<Pick<AriaAttributes, 'aria-label'>>>\ninterface Target extends Omit<Base, 'x'> { own: 1 }",
      ["aria-label"],
    ],
    ["PropsWithChildren", "interface Target extends PropsWithChildren { own: 1 }", ["children"]],
    ["generic PropsWithChildren", "type Target = PropsWithChildren<{ own: 1 }>", ["children"]],
    ["renamed PropsWithChildren", "type Target = WithKids<{ own: 1 }>", ["children"]],
    [
      "qualified PropsWithChildren",
      "type Target = React.PropsWithChildren<{ own: 1 }>",
      ["children"],
    ],
    [
      "PropsWithChildren passed to a project wrapper",
      "type Wrap<B> = B & Omit<HTMLAttributes<Element>, keyof B>\ntype Target = Wrap<PropsWithChildren<{ own: 1 }>>",
      ["children"],
    ],
    [
      "PropsWithChildren of one union branch",
      "type Target = (PropsWithChildren & { own: 1 }) | (HTMLAttributes<Element> & { own: 2 })",
      ["children"],
    ],
    [
      "a project alias with a key parameter",
      "type Select<K extends keyof AriaAttributes> = Pick<AriaAttributes, K>\ntype Target = Select<'aria-label'> & { own: 1 }",
      ["aria-label"],
    ],
    [
      "nested project wrappers",
      "type Wrap<B> = { [K in keyof B]: B[K] } & HTMLAttributes<Element>\ntype Target = Wrap<Wrap<PropsWithChildren<{ own: 1 }>>>",
      ["children"],
    ],
  ])("Shows external props included by %s", (_name, declarations, names) => {
    expect(targetNames(declarations)).toEqual([...names, "own"]);
  });

  it.each([
    ["a parent", "interface Target extends HTMLAttributes<Element> { own: 1 }"],
    ["Omit", "type Target = Omit<HTMLAttributes<Element>, 'id'> & { own: 1 }"],
    ["Pick of every key", "type Target = Pick<AriaAttributes, keyof AriaAttributes> & { own: 1 }"],
    [
      "Pick used by a property",
      "type Target = HTMLAttributes<Element> & { own: Pick<HTMLAttributes<Element>, 'id'> }",
    ],
    [
      "a project type named Pick",
      "type Pick<T, K extends keyof T> = { [P in K]: T[P] }\ntype Target = Pick<AriaAttributes, 'aria-label'> & { own: 1 }",
    ],
    [
      "a project type named PropsWithChildren",
      "namespace Own { export type PropsWithChildren<T> = T & HTMLAttributes<Element> }\ntype Target = Own.PropsWithChildren<{ own: 1 }>",
    ],
    [
      "Pick passed to Record",
      "type Target = HTMLAttributes<Element> & Record<'own', Pick<AriaAttributes, 'aria-label'>>",
    ],
    [
      "Pick passed to a wrapper that uses it for a property",
      "type Box<T> = { own: T }\ntype Target = HTMLAttributes<Element> & Box<Pick<HTMLAttributes<Element>, 'id'>>",
    ],
    [
      "a parent after Omit removes the named prop",
      "type Base = PropsWithChildren<{ own: 1 }>\ntype Target = Omit<Base, 'children'> & HTMLAttributes<Element>",
    ],
    [
      "a parent after Omit removes the named prop by a computed key",
      "type Base = PropsWithChildren<{ own: 1 }>\ntype Target = Omit<Base, keyof { children: 1 }> & HTMLAttributes<Element>",
    ],
    [
      "a generic wrapper that omits an explicit key",
      "type Without<T, K> = Omit<T, keyof K>\ntype Base = Pick<AriaAttributes, 'aria-label'> & { own: 1 }\ntype Target = HTMLAttributes<Element> & Without<Base, AriaAttributes>",
    ],
    ["Pick written inside a package", "type Target = LabelProps & { own: 1 }"],
    [
      "an inner Pick whose key the outer one drops",
      "type Inner = Pick<HTMLAttributes<Element>, 'id' | 'onClick'> & { own: 1 }\ntype Target = HTMLAttributes<Element> & Pick<Inner, 'own'>",
    ],
    [
      "PropsWithChildren whose children Pick drops",
      "type Target = HTMLAttributes<Element> & Pick<PropsWithChildren<{ own: 1 }>, 'own'>",
    ],
  ])("Hides external props included by %s", (_name, declarations) => {
    expect(targetNames(declarations)).toEqual(["own"]);
  });

  it.each([
    ["Pick", "type Target = Pick<HTMLAttributes<Element>, 'id' | 'aria-label'> & { own: 1 }"],
    [
      "Pick in a generic alias",
      "type Select<T, K extends keyof T> = Pick<T, K>\ntype Target = Select<HTMLAttributes<Element>, 'id' | 'aria-label'> & { own: 1 }",
    ],
  ])("Hides only what an ignored type declares itself from %s", (_name, declarations) => {
    expect(targetNames(declarations, { ignoreTypes: ["HTMLAttributes"] })).toEqual([
      "aria-label",
      "own",
    ]);
  });

  it.each([
    ["an alias", "type Base = Pick<Aria, 'aria-label'>\ntype Target = Base & { own: 1 }", {}],
    [
      "a parent",
      "interface Base extends Aria {}\ninterface Target extends Base { own: 1 }",
      {
        externalTypes: "resolve",
        presets: [],
      },
    ],
  ] satisfies [string, string, Partial<DocgenConfig>][])(
    "Ignores a type by the name its import gives it in %s",
    (_name, declarations, config) => {
      expect(targetNames(declarations, { ...config, ignoreTypes: ["Aria"] })).toEqual(["own"]);
    },
  );

  it("Survives a key alias that refers to itself", () => {
    const declarations =
      "type Keys = Keys | 'id'\ntype Target = Pick<HTMLAttributes<Element>, Keys> & { own: 1 }";

    expect(targetNames(declarations)).toContain("own");
  });

  it.each([
    ["no react preset", { presets: ["typescript", "dom"] }, ["aria-label", "children", "own"]],
    ["no presets", { presets: [] }, ["aria-label", "children", "own"]],
    ["externalTypes resolve", { externalTypes: "resolve" }, ["aria-label", "children", "own"]],
    ["externalTypes ignore", { externalTypes: "ignore" }, ["own"]],
    ["an ignored source of Pick", { ignoreTypes: ["AriaAttributes"] }, ["children", "own"]],
    ["an ignored PropsWithChildren", { ignoreTypes: ["PropsWithChildren"] }, ["aria-label", "own"]],
    ["skipPropsFromExternalFiles", { skipPropsFromExternalFiles: true }, ["own"]],
  ] satisfies [string, Partial<DocgenConfig>, string[]][])(
    "Applies %s to explicitly included props",
    (_name, config, names) => {
      const declarations =
        "type Target = HTMLAttributes<Element> & Pick<AriaAttributes, 'aria-label'> & PropsWithChildren & { own: 1 }";

      expect(targetNames(declarations, config)).toEqual(names);
    },
  );
});
