import type * as TypeScript from "typescript";

import { isExternalPath, normalizePath } from "../utils";
import { findModuleSpecifier } from "./semantic-reference";
import { isProjectSemanticDeclaration } from "./semantic-source";

type DependencyContext = {
  ts: typeof TypeScript;
  checker: TypeScript.TypeChecker;

  /**
   * Missing source paths whose creation would make an import resolve to them.
   */
  findModuleCandidates: (specifier: string, fromFile: string) => string[];
};

type AddExportStarFilesOptions = {
  context: DependencyContext;
  moduleFile: TypeScript.SourceFile;
  name: string | undefined;
  files: Set<string>;
};

/**
 * Adds the files `export *` passes `name` through: it leaves no alias behind, so they come from the
 * syntax. With no `name`, or one the module does not export, any of them could start to provide
 * it.
 */
export const addExportStarFiles = (options: AddExportStarFilesOptions): void => {
  const { context, moduleFile, name, files } = options;

  const { ts, checker, findModuleCandidates } = context;
  const exports = (sourceFile: TypeScript.SourceFile): boolean => {
    const moduleSymbol = checker.getSymbolAtLocation(sourceFile);

    return Boolean(name && moduleSymbol && checker.tryGetMemberInModuleExports(name, moduleSymbol));
  };
  const onlyExporting = exports(moduleFile);
  const visited = new Set<TypeScript.SourceFile>();
  const visit = (sourceFile: TypeScript.SourceFile): void => {
    if (visited.has(sourceFile)) {
      return;
    }

    visited.add(sourceFile);
    const fileName = normalizePath(sourceFile.fileName);

    for (const statement of sourceFile.statements) {
      if (
        !ts.isExportDeclaration(statement) ||
        statement.exportClause ||
        !statement.moduleSpecifier ||
        !ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        continue;
      }

      const target = checker.getSymbolAtLocation(statement.moduleSpecifier)?.declarations?.[0];

      if (
        target &&
        (!ts.isSourceFile(target) ||
          isExternalPath(normalizePath(target.fileName)) ||
          (onlyExporting && !exports(target)))
      ) {
        continue;
      }

      for (const candidate of findModuleCandidates(statement.moduleSpecifier.text, fileName)) {
        files.add(candidate);
      }

      if (target) {
        files.add(normalizePath(target.fileName));
        visit(target);
      }
    }
  };
  visit(moduleFile);
};

/**
 * The name an alias takes from its module; a namespace import takes all of them.
 */
const getImportedName = (
  ts: typeof TypeScript,
  declaration: TypeScript.Declaration,
): string | undefined => {
  return ts.isImportSpecifier(declaration) || ts.isExportSpecifier(declaration)
    ? (declaration.propertyName ?? declaration.name).text
    : undefined;
};

/**
 * The files of the project a declaration can take its meaning from: everything its identifiers lead
 * to, including what the result does not show, such as the condition of a conditional type. Files
 * that declare something global are not found this way, see `declaresAmbientTypes`.
 */
export const collectReachableFiles = (
  context: DependencyContext,
  roots: readonly TypeScript.Node[],
): Set<string> => {
  const { ts, checker, findModuleCandidates } = context;
  const files = new Set<string>();
  const visited = new Set<TypeScript.Node>();
  const pending: TypeScript.Node[] = [];

  const addDeclaration = (declaration: TypeScript.Node): void => {
    if (isProjectSemanticDeclaration(declaration) && !visited.has(declaration)) {
      visited.add(declaration);
      files.add(normalizePath(declaration.getSourceFile().fileName));
      pending.push(declaration);
    }
  };

  const addModule = (specifier: TypeScript.StringLiteralLike, name: string | undefined): void => {
    const moduleFile = checker.getSymbolAtLocation(specifier)?.declarations?.[0];

    if (moduleFile && (!ts.isSourceFile(moduleFile) || !isProjectSemanticDeclaration(moduleFile))) {
      return;
    }

    const importer = normalizePath(specifier.getSourceFile().fileName);

    for (const candidate of findModuleCandidates(specifier.text, importer)) {
      files.add(candidate);
    }

    if (moduleFile) {
      files.add(normalizePath(moduleFile.fileName));
      addExportStarFiles({
        context,
        moduleFile,
        name,
        files,
      });
    }
  };

  const addSymbol = (located: TypeScript.Symbol | undefined): void => {
    let symbol = located;
    const aliases = new Set<TypeScript.Symbol>();

    while (symbol && symbol.flags & ts.SymbolFlags.Alias && !aliases.has(symbol)) {
      aliases.add(symbol);

      for (const declaration of symbol.declarations ?? []) {
        if (isProjectSemanticDeclaration(declaration)) {
          files.add(normalizePath(declaration.getSourceFile().fileName));
        }

        const specifier = findModuleSpecifier(ts, declaration);

        if (specifier) {
          addModule(specifier, getImportedName(ts, declaration));
        }
      }

      symbol = checker.getImmediateAliasedSymbol(symbol);
    }

    for (const declaration of symbol?.declarations ?? []) {
      addDeclaration(declaration);
    }
  };

  const visit = (node: TypeScript.Node): void => {
    if (visited.has(node)) {
      return;
    }

    visited.add(node);

    if (ts.isIdentifier(node)) {
      addSymbol(checker.getSymbolAtLocation(node));
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      addModule(node.argument.literal, undefined);
      addSymbol(checker.getSymbolAtLocation(node.argument.literal));
    }

    ts.forEachChild(node, visit);
  };

  roots.forEach(addDeclaration);

  for (let next = pending.pop(); next; next = pending.pop()) {
    ts.forEachChild(next, visit);
  }

  return files;
};

/**
 * Whether a file declares something every other file can see: its changes can matter to a schema no
 * dependency leads to, even one that fails to find the name.
 */
export const declaresAmbientTypes = (
  ts: typeof TypeScript,
  sourceFile: TypeScript.SourceFile,
): boolean => {
  return ts.isExternalModule(sourceFile)
    ? sourceFile.statements.some((statement) => {
        return (
          ts.isModuleDeclaration(statement) &&
          (ts.isStringLiteral(statement.name) ||
            Boolean(statement.flags & ts.NodeFlags.GlobalAugmentation))
        );
      })
    : sourceFile.text.trim().length > 0;
};
