import type { DocgenConfig } from "../public/config";
import type { TypeScriptSemanticService } from "./semantic-service";

import { isExternalPath, normalizePath } from "../utils/path-utils";
import { addExportStarFiles } from "./semantic-dependencies";
import { isSemanticTargetDeclaration } from "./semantic-reference";

export type SemanticExportedType =
  | {
      status: "resolved";
      /**
       * Source file where the exported type declaration was found.
       */
      filePath: string;
      /**
       * Declaration name after export aliasing.
       */
      typeName: string;
      /**
       * Files traversed while resolving the exported type.
       */
      deps: string[];
    }
  | {
      status: "moduleUnresolved" | "symbolUnexported";
      /**
       * Files whose creation or change can make the type resolvable.
       */
      deps: string[];
    };

/**
 * Resolves `importedName` exported from `specifier` as seen from `fromFile`.
 */
export const resolveSemanticExport = (
  service: TypeScriptSemanticService,
  config: Pick<DocgenConfig, "externalTypes">,
  options: { specifier: string; importedName: string; fromFile: string },
): SemanticExportedType => {
  const { specifier, importedName, fromFile } = options;
  const { path, candidates } = service.resolveModule(specifier, fromFile);
  if (!path) {
    return { status: "moduleUnresolved", deps: candidates };
  }
  const program = service.getProgramWith(path);
  const checker = program?.getTypeChecker();
  const sourceFile = program?.getSourceFile(path);
  const moduleSymbol = sourceFile && checker?.getSymbolAtLocation(sourceFile);
  if (!checker || !sourceFile || !moduleSymbol) {
    if (program && sourceFile) {
      service.checkSyntax(program, sourceFile);
    }
    return { status: "symbolUnexported", deps: [path] };
  }
  // TypeScript recovers from syntax errors, but a type read from a broken file is not trusted.
  const hasSyntaxError = (files: Iterable<string>): boolean =>
    [...files].filter((file) => {
      const visited = program?.getSourceFile(file);
      return program && visited && service.checkSyntax(program, visited);
    }).length > 0;

  const ts = service.getTypeScript();
  const deps = new Set([path]);
  addExportStarFiles(
    {
      ts,
      checker,
      findModuleCandidates: (missing, importer) =>
        service.resolveModule(missing, importer).candidates,
    },
    sourceFile,
    importedName,
    deps,
  );
  const exported = checker.tryGetMemberInModuleExports(importedName, moduleSymbol);
  let symbol = exported;
  while (symbol && symbol.flags & ts.SymbolFlags.Alias) {
    for (const declaration of symbol.declarations ?? []) {
      deps.add(normalizePath(declaration.getSourceFile().fileName));
    }
    symbol = checker.getImmediateAliasedSymbol(symbol);
  }
  const declaration = symbol?.declarations?.find((candidate) =>
    isSemanticTargetDeclaration(ts, candidate),
  );
  if (
    !declaration ||
    !isSemanticTargetDeclaration(ts, declaration) ||
    (config.externalTypes !== "resolve" && isExternalPath(declaration.getSourceFile().fileName))
  ) {
    hasSyntaxError(deps);
    return { status: "symbolUnexported", deps: [...deps] };
  }
  const filePath = normalizePath(declaration.getSourceFile().fileName);
  deps.add(filePath);
  if (hasSyntaxError(deps)) {
    return { status: "symbolUnexported", deps: [...deps] };
  }
  return { status: "resolved", filePath, typeName: declaration.name.text, deps: [...deps] };
};
