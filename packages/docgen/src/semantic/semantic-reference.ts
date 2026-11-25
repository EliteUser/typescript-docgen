import type * as TypeScript from "typescript";

import type { DocgenConfig } from "../config";
import type { DocType, DocTypeReferenceTarget } from "../schema";
import type { ResolverDiagnostic } from "../utils";
import type { SemanticTargetDeclaration, SemanticReferenceLinks } from "./semantic-reference.types";

import { resolvePresetDisplayAlias, isIgnoredTypeName } from "../config";
import { createReferenceDocType } from "../model";
import { normalizePath } from "../utils";
import { DiagnosticMessages } from "./semantic-reference.constants";
import { getPresetDeclarationFile, isProjectSemanticDeclaration } from "./semantic-source";

type SemanticReferenceContext = {
  ts: typeof TypeScript;
  checker: TypeScript.TypeChecker;
  config: Pick<DocgenConfig, "externalTypes" | "ignoreTypes" | "presets">;
  links: SemanticReferenceLinks;
};

type LinkReferenceTargetOptions = {
  context: SemanticReferenceContext;
  links: SemanticReferenceLinks;
  located: TypeScript.Symbol | undefined;
  name: string;
};

type BuildSemanticReferenceOptions = {
  context: SemanticReferenceContext;
  symbol: TypeScript.Symbol | undefined;
  name: string;
  typeArguments: DocType[];
};

type RecordMissingModuleOptions = {
  context: SemanticReferenceContext;
  links: SemanticReferenceLinks;
  located: TypeScript.Symbol | undefined;
};

export const isSemanticTargetDeclaration = (
  ts: typeof TypeScript,
  declaration: TypeScript.Declaration,
): declaration is SemanticTargetDeclaration => {
  return (
    ts.isInterfaceDeclaration(declaration) ||
    ts.isTypeAliasDeclaration(declaration) ||
    ts.isEnumDeclaration(declaration)
  );
};

export const semanticTargetKey = (target: DocTypeReferenceTarget): string => {
  const { name, filePath } = target;

  return `${filePath}\0${name}`;
};

/**
 * Where a reference to `declaration` points: a default export and a renamed import both go by the
 * declared name, which is also the name of the entry documenting it.
 */
export const semanticDeclarationTarget = (
  declaration: SemanticTargetDeclaration,
  links: SemanticReferenceLinks,
): DocTypeReferenceTarget => {
  const { rootSourceFile, rootFile } = links;

  const sourceFile = declaration.getSourceFile();

  return {
    name: declaration.name.text,
    filePath: sourceFile === rootSourceFile ? rootFile : normalizePath(sourceFile.fileName),
  };
};

export const buildMissingModuleDiagnostic = (
  specifier: string,
  importer: string,
): ResolverDiagnostic => {
  return {
    code: "module-resolution-failed",
    message: DiagnosticMessages.MODULE_NOT_RESOLVED(specifier, importer),
    specifier,
    importer,
  };
};

/**
 * The specifier of the import or re-export `declaration` belongs to.
 */
export const findModuleSpecifier = (
  ts: typeof TypeScript,
  declaration: TypeScript.Node,
): TypeScript.StringLiteral | undefined => {
  const statement = ts.findAncestor(
    declaration,
    (node): node is TypeScript.ImportDeclaration | TypeScript.ExportDeclaration => {
      return ts.isImportDeclaration(node) || ts.isExportDeclaration(node);
    },
  );
  const specifier = statement?.moduleSpecifier;

  return specifier && ts.isStringLiteral(specifier) ? specifier : undefined;
};

/**
 * Reports the import that leaves a reference without a target.
 */
export const recordMissingModule = (options: RecordMissingModuleOptions): void => {
  const { context, links, located } = options;

  const { ts, checker } = context;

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
  options: LinkReferenceTargetOptions,
): DocTypeReferenceTarget | undefined => {
  const { context, links, located, name } = options;

  const { ts, checker, config } = context;
  recordMissingModule({
    context,
    links,
    located,
  });
  const symbol =
    located && located.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(located) : located;
  const declaration = symbol?.declarations?.find(
    (candidate): candidate is SemanticTargetDeclaration =>
      isSemanticTargetDeclaration(ts, candidate),
  );

  if (!symbol || !declaration) {
    return undefined;
  }

  const isProject = isProjectSemanticDeclaration(declaration);
  const file = getPresetDeclarationFile(links.program, declaration);

  if (
    /* An import can rename the type; `ignoreTypes` names what it declares too. */
    [name, declaration.name.text].some((candidate) => {
      return isIgnoredTypeName({
        config,
        name: candidate,
        file,
      });
    }) ||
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
export const buildSemanticReference = (options: BuildSemanticReferenceOptions): DocType => {
  const { context, symbol, name, typeArguments } = options;

  const { links, config } = context;
  const target = linkReferenceTarget({
    context,
    links,
    located: symbol,
    name,
  });

  return createReferenceDocType({
    name: target ? name : resolvePresetDisplayAlias(config.presets, name),
    typeArguments,
    target,
  });
};
