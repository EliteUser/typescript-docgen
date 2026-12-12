import type * as TypeScript from "typescript";

import type { DocgenConfig, DocTagParser, PresetDeclarationFile } from "../config";
import type { DocTagValue } from "../schema";
import type { JSDocData } from "./semantic-source.types";

import { isExternalPath, normalizePath } from "../utils";

type GetSemanticJSDocOptions = {
  context: {
    ts: typeof TypeScript;
    checker: TypeScript.TypeChecker;
    config: Pick<DocgenConfig, "tags">;
  };
  subject: TypeScript.Symbol | TypeScript.Signature;
};

type TransientSymbol = TypeScript.Symbol & {
  links?: { checkFlags?: number };
};

const READONLY_CHECK_FLAG = 8;

/**
 * Whether a checker declaration belongs to the project rather than an installed package or a
 * TypeScript library file.
 */
export const isProjectSemanticDeclaration = (declaration: TypeScript.Node | undefined): boolean => {
  return (
    declaration !== undefined &&
    !isExternalPath(normalizePath(declaration.getSourceFile().fileName))
  );
};

export const getPresetDeclarationFile = (
  program: TypeScript.Program,
  declaration: TypeScript.Node | undefined,
): PresetDeclarationFile | undefined => {
  if (!declaration) {
    return undefined;
  }

  const sourceFile = declaration.getSourceFile();

  return {
    path: normalizePath(sourceFile.fileName),
    isDefaultLibrary: program.isSourceFileDefaultLibrary(sourceFile),
  };
};

export const hasReadonlyModifier = (
  ts: typeof TypeScript,
  declaration: TypeScript.Declaration,
): boolean => {
  return Boolean(
    ts.canHaveModifiers(declaration) &&
    ts
      .getModifiers(declaration)
      ?.some((modifier) => modifier.kind === ts.SyntaxKind.ReadonlyKeyword),
  );
};

/**
 * The readonly a property ends up with, as the checker's `isReadonlySymbol` decides it: mapped
 * properties (`Readonly<T>`, `-readonly`) carry it only in checker flags and have no value
 * declaration, while properties instantiated from a generic keep the modifier on theirs.
 */
export const isReadonlyProperty = (
  ts: typeof TypeScript,
  symbol: TypeScript.Symbol,
  declaration: TypeScript.Declaration | undefined,
): boolean => {
  // Internal TS 6 API (`links.checkFlags`, `CheckFlags.Readonly`): recheck on the TS 7.1 port.
  if (symbol.flags & ts.SymbolFlags.Transient) {
    return (
      Boolean(((symbol as TransientSymbol).links?.checkFlags ?? 0) & READONLY_CHECK_FLAG) ||
      (symbol.valueDeclaration !== undefined && hasReadonlyModifier(ts, symbol.valueDeclaration))
    );
  }

  return declaration ? hasReadonlyModifier(ts, declaration) : false;
};

export const semanticSourceLocation = (
  declaration: TypeScript.Node,
): {
  filePath: string;
  line: number;
  column: number;
} => {
  const sourceFile = declaration.getSourceFile();
  const position = sourceFile.getLineAndCharacterOfPosition(declaration.getStart(sourceFile));

  return {
    filePath: normalizePath(sourceFile.fileName),
    line: position.line + 1,
    column: position.character,
  };
};

export const isRestParameter = (
  ts: typeof TypeScript,
  declaration: TypeScript.Declaration | undefined,
): boolean => {
  return Boolean(declaration && ts.isParameter(declaration) && declaration.dotDotDotToken);
};

type RawTagValue = string | string[] | true;

const parseTagValue = (value: RawTagValue, parser: DocTagParser): DocTagValue => {
  if (Array.isArray(value)) {
    return value.map((item) => parseTagValue(item, parser));
  }

  try {
    return parser(value === true ? "" : value);
  } catch {
    return value;
  }
};

export const getSemanticJSDoc = (options: GetSemanticJSDocOptions): JSDocData => {
  const { context, subject } = options;

  const raw = new Map<string, RawTagValue>();
  let defaultValue: string | undefined;

  for (const tag of subject.getJsDocTags()) {
    const text = context.ts.displayPartsToString(tag.text ?? []);
    const lowerCased = tag.name.toLowerCase();
    const name = lowerCased === "defaultvalue" ? "default" : lowerCased;
    const existing = raw.get(name);

    if (name === "default") {
      defaultValue = text || undefined;
      raw.set(name, text || true);
    } else if (existing === undefined) {
      raw.set(name, text || true);
    } else {
      const values = Array.isArray(existing) ? existing : [existing === true ? "" : existing];
      raw.set(name, [...values, text]);
    }
  }

  const parsers = new Map(Object.entries(context.config.tags));

  return {
    description: context.ts.displayPartsToString(subject.getDocumentationComment(context.checker)),
    tags: Object.fromEntries(
      [...raw].map(([name, value]) => {
        const parser = parsers.get(name);

        return [name, parser ? parseTagValue(value, parser) : value];
      }),
    ),
    defaultValue,
  };
};
