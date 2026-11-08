import type * as TypeScript from "typescript";

import type { DocgenConfig } from "../public/config";
import type { JSDocData } from "../utils/jsdoc";

import { applyJSDocTagParsers, collectJSDocData } from "../utils/jsdoc";
import { isExternalPath, normalizePath } from "../utils/path-utils";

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

export const semanticSourceLocation = (
  declaration: TypeScript.Declaration,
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

type SemanticJsDocContext = {
  ts: typeof TypeScript;
  checker: TypeScript.TypeChecker;
  config: Pick<DocgenConfig, "tags">;
};

export const getSemanticJSDoc = (options: {
  context: SemanticJsDocContext;
  subject: TypeScript.Symbol | TypeScript.Signature;
}): JSDocData => {
  const { context, subject } = options;
  const description = context.ts.displayPartsToString(
    subject.getDocumentationComment(context.checker),
  );
  const tags = subject.getJsDocTags().map((tag) => {
    const value = context.ts.displayPartsToString(tag.text ?? []);
    return { name: tag.name, value: value || (true as const) };
  });
  return applyJSDocTagParsers(collectJSDocData(description, tags), context.config.tags);
};
