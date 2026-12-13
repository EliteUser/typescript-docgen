import type { DocgenConfig } from "../config";
import type { SemanticExportedType } from "./semantic-exports.types";
import type { SemanticTargetDeclaration } from "./semantic-reference.types";
import type { TypeScriptSemanticService } from "./semantic-service";

import { isExternalPath, normalizePath } from "../utils";
import { addExportStarFiles } from "./semantic-dependencies";
import { findModuleSpecifier, isSemanticTargetDeclaration } from "./semantic-reference";

type ResolveSemanticExportOptions = {
  service: TypeScriptSemanticService;
  config: Pick<DocgenConfig, "externalTypes">;
  specifier: string;
  importedName: string;
  fromFile: string;
};

/**
 * Resolves `importedName` exported from `specifier` as seen from `fromFile`.
 */
export const resolveSemanticExport = (
  options: ResolveSemanticExportOptions,
): SemanticExportedType => {
  const { service, config, specifier, importedName, fromFile } = options;

  const { path, candidates } = service.resolveModule(specifier, fromFile);

  if (!path) {
    return {
      status: "moduleUnresolved",
      deps: candidates,
    };
  }

  const program = service.getProgramWith(path);
  const checker = program?.getTypeChecker();
  const sourceFile = program?.getSourceFile(path);
  const moduleSymbol = sourceFile && checker?.getSymbolAtLocation(sourceFile);

  if (!checker || !sourceFile || !moduleSymbol) {
    if (program && sourceFile) {
      service.checkSyntax({
        program,
        sourceFile,
      });
    }

    return {
      status: "symbolUnexported",
      deps: [path],
    };
  }

  /* TypeScript recovers from syntax errors, but a type read from a broken file is not trusted. */
  const hasSyntaxError = (files: Iterable<string>): boolean => {
    return (
      [...files].filter((file) => {
        const visited = program?.getSourceFile(file);

        return (
          program &&
          visited &&
          service.checkSyntax({
            program,
            sourceFile: visited,
          })
        );
      }).length > 0
    );
  };

  const ts = service.getTypeScript();
  const deps = new Set([...candidates, path]);
  addExportStarFiles({
    context: {
      ts,
      checker,
      findModuleCandidates: (specifierText, importer) => {
        return service.findModuleCandidates(specifierText, importer);
      },
    },
    moduleFile: sourceFile,
    name: importedName,
    files: deps,
  });
  const exported = checker.tryGetMemberInModuleExports(importedName, moduleSymbol);
  let symbol = exported;

  while (symbol && symbol.flags & ts.SymbolFlags.Alias) {
    for (const declaration of symbol.declarations ?? []) {
      const importer = normalizePath(declaration.getSourceFile().fileName);
      const reexported = findModuleSpecifier(ts, declaration);
      deps.add(importer);

      for (const candidate of reexported
        ? service.findModuleCandidates(reexported.text, importer)
        : []) {
        deps.add(candidate);
      }
    }

    symbol = checker.getImmediateAliasedSymbol(symbol);
  }

  const declaration = symbol?.declarations?.find(
    (candidate): candidate is SemanticTargetDeclaration => {
      return isSemanticTargetDeclaration(ts, candidate);
    },
  );

  if (
    !declaration ||
    (config.externalTypes !== "resolve" && isExternalPath(declaration.getSourceFile().fileName))
  ) {
    hasSyntaxError(deps);

    return {
      status: "symbolUnexported",
      deps: [...deps],
    };
  }

  const filePath = normalizePath(declaration.getSourceFile().fileName);
  deps.add(filePath);

  if (hasSyntaxError(deps)) {
    return {
      status: "symbolUnexported",
      deps: [...deps],
    };
  }

  return {
    status: "resolved",
    filePath,
    typeName: declaration.name.text,
    deps: [...deps],
  };
};
