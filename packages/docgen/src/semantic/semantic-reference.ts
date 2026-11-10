import type * as TypeScript from "typescript";

import type { DocgenConfig } from "../public/config";
import type { DocType, DocTypeReferenceTarget } from "../schema/doc-schema";
import type { ResolverDiagnostic } from "../utils/diagnostics";

import { createReferenceDocType } from "../model/doc-type-factory";
import { resolvePresetDisplayAlias } from "../public/presets";
import { isIgnoredTypeName } from "../resolver/ignored-types";
import { normalizePath } from "../utils/path-utils";
import { getPresetDeclarationFile, isProjectSemanticDeclaration } from "./semantic-source";

export type SemanticTargetDeclaration =
  | TypeScript.InterfaceDeclaration
  | TypeScript.TypeAliasDeclaration
  | TypeScript.EnumDeclaration;

/**
 * State of the references seen while building one schema.
 */
export type SemanticReferenceLinks = {
  program: TypeScript.Program;
  /**
   * The documented file goes by the path the caller gave, which may name an in-memory source.
   */
  rootSourceFile: TypeScript.SourceFile;
  rootFile: string;
  /**
   * Target symbols by target key. Only the entries that survive filtering decide which of them
   * become related types.
   */
  symbols: Map<string, TypeScript.Symbol>;
  /**
   * Imports whose module does not resolve, by importer and specifier.
   */
  missingModules: Map<string, ResolverDiagnostic>;
};

type SemanticReferenceContext = {
  ts: typeof TypeScript;
  checker: TypeScript.TypeChecker;
  config: Pick<DocgenConfig, "externalTypes" | "ignoreTypes" | "presets">;
  links: SemanticReferenceLinks;
};

export const isSemanticTargetDeclaration = (
  ts: typeof TypeScript,
  declaration: TypeScript.Declaration,
): declaration is SemanticTargetDeclaration =>
  ts.isInterfaceDeclaration(declaration) ||
  ts.isTypeAliasDeclaration(declaration) ||
  ts.isEnumDeclaration(declaration);

export const semanticTargetKey = ({ name, filePath }: DocTypeReferenceTarget): string =>
  `${filePath}\0${name}`;

/**
 * Where a reference to `declaration` points: a default export and a renamed import both go by the
 * declared name, which is also the name of the entry documenting it.
 */
export const semanticDeclarationTarget = (
  declaration: SemanticTargetDeclaration,
  { rootSourceFile, rootFile }: SemanticReferenceLinks,
): DocTypeReferenceTarget => {
  const sourceFile = declaration.getSourceFile();
  return {
    name: declaration.name.text,
    filePath: sourceFile === rootSourceFile ? rootFile : normalizePath(sourceFile.fileName),
  };
};

export const buildMissingModuleDiagnostic = (
  specifier: string,
  importer: string,
): ResolverDiagnostic => ({
  code: "module-resolution-failed",
  message: `Could not resolve "${specifier}" from "${importer}".`,
  specifier,
  importer,
});

/**
 * The specifier of the import or re-export `declaration` belongs to.
 */
export const findModuleSpecifier = (
  ts: typeof TypeScript,
  declaration: TypeScript.Node,
): TypeScript.StringLiteral | undefined => {
  const statement = ts.findAncestor(
    declaration,
    (node): node is TypeScript.ImportDeclaration | TypeScript.ExportDeclaration =>
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node),
  );
  const specifier = statement?.moduleSpecifier;
  return specifier && ts.isStringLiteral(specifier) ? specifier : undefined;
};

/**
 * Reports the import that leaves a reference without a target.
 */
export const recordMissingModule = (
  { ts, checker }: SemanticReferenceContext,
  links: SemanticReferenceLinks,
  located: TypeScript.Symbol | undefined,
): void => {
  let current = located;
  while (current && current.flags & ts.SymbolFlags.Alias) {
    const next: TypeScript.Symbol | undefined = checker.getImmediateAliasedSymbol(current);
    const declaration = current.declarations?.[0];
    const specifier = declaration && findModuleSpecifier(ts, declaration);
    if (!next?.declarations?.length && specifier && !checker.getSymbolAtLocation(specifier)) {
      const importer = normalizePath(specifier.getSourceFile().fileName);
      links.missingModules.set(
        `${importer}\0${specifier.text}`,
        buildMissingModuleDiagnostic(specifier.text, importer),
      );
    }
    current = next;
  }
};

const linkReferenceTarget = (
  context: SemanticReferenceContext,
  links: SemanticReferenceLinks,
  located: TypeScript.Symbol | undefined,
  name: string,
): DocTypeReferenceTarget | undefined => {
  const { ts, checker, config } = context;
  recordMissingModule(context, links, located);
  const symbol =
    located && located.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(located) : located;
  const declaration = symbol?.declarations?.find((candidate) =>
    isSemanticTargetDeclaration(ts, candidate),
  ) as SemanticTargetDeclaration | undefined;
  if (!symbol || !declaration) {
    return undefined;
  }
  const isProject = isProjectSemanticDeclaration(declaration);
  const file = getPresetDeclarationFile(links.program, declaration);
  if (
    // An import can rename the type; `ignoreTypes` names what it declares too.
    [name, declaration.name.text].some((candidate) =>
      isIgnoredTypeName({ config, name: candidate, file }),
    ) ||
    (!isProject &&
      (config.externalTypes !== "resolve" ||
        links.program.isSourceFileDefaultLibrary(declaration.getSourceFile())))
  ) {
    return undefined;
  }
  const target = semanticDeclarationTarget(declaration, links);
  links.symbols.set(semanticTargetKey(target), symbol);
  return target;
};

/**
 * The one place that gives a reference its target and its display name.
 */
export const buildSemanticReference = (options: {
  context: SemanticReferenceContext;
  symbol: TypeScript.Symbol | undefined;
  name: string;
  typeArguments: DocType[];
}): DocType => {
  const { context, symbol, name, typeArguments } = options;
  const { links, config } = context;
  const target = linkReferenceTarget(context, links, symbol, name);
  return createReferenceDocType({
    name: target ? name : resolvePresetDisplayAlias(config.presets, name),
    typeArguments,
    target,
  });
};
