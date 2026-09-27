import type * as TypeScript from "typescript";

import type { DocgenConfig } from "../public/config";
import type { JSDocData } from "../utils/jsdoc";

import { applyJSDocTagParsers, collectJSDocData } from "../utils/jsdoc";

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
