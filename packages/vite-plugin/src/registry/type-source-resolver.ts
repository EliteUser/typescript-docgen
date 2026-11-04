import type { DocgenProject } from "@synthfall/oxc-ts-docgen";
import type { TSType } from "oxc-parser";

import type { GetDocsTypeImport } from "../scanner/get-docs-call-scanner";

export type TypeSourceImportResolver = Pick<
  DocgenProject,
  | "resolveImportedTypeSource"
  | "resolveImportedTypeDependencies"
  | "resolveMissingImportCandidates"
  | "resolveImportPath"
>;

export type ResolvedExportedTarget = {
  /**
   * Resolution status for a valid exported symbol target.
   */
  status: "resolved";
  /**
   * Source file where the exported type declaration was found.
   */
  filePath: string;
  /**
   * Declaration name after export alias resolution.
   */
  typeName: string;
  /**
   * Files traversed while resolving the exported target.
   */
  deps: string[];
};
export type ModuleResolvedSymbolUnexportedTarget = {
  /**
   * Resolution status when the module exists but does not export the requested symbol.
   */
  status: "moduleResolvedSymbolUnexported";
  /**
   * Resolved module file that should be tracked for HMR recovery.
   */
  filePath: string;
  /**
   * Requested symbol name.
   */
  typeName: string;
  /**
   * Recovery dependency files.
   */
  deps: string[];
};
export type ModuleUnresolvedTarget = {
  /**
   * Resolution status when the import specifier cannot be resolved to a module.
   */
  status: "moduleUnresolved";
  /**
   * Requested symbol name.
   */
  typeName: string;
  /**
   * Recovery dependency files.
   */
  deps: string[];
};
export type ExportedTargetResolution =
  | ResolvedExportedTarget
  | ModuleResolvedSymbolUnexportedTarget
  | ModuleUnresolvedTarget;
export type TypeSourceResolution = {
  /**
   * Import specifier from the consuming module.
   */
  importSource: string;
  /**
   * Imported symbol name after local alias lookup.
   */
  importedName: string;
  /**
   * Exported-target resolution result.
   */
  target: ExportedTargetResolution;
};
export type ResolveExportedTargetOptions = {
  /**
   * Import specifier from the consuming module.
   */
  specifier: string;
  /**
   * Exported symbol name to resolve.
   */
  importedName: string;
  /**
   * File that owns the import-like target.
   */
  fromFile: string;
  /**
   * Resolver used for exported type and module-path lookup.
   */
  resolver: TypeSourceImportResolver;
};
export type ResolveTypeSourceOptions = {
  typeName: string;
  typeImports: Map<string, GetDocsTypeImport>;
  currentFile: string;
  resolver: TypeSourceImportResolver;
};
export const extractExactTypeName = (typeArg: TSType): string | undefined => {
  if (typeArg.type !== "TSTypeReference") {
    return undefined;
  }
  if (typeArg.typeArguments && typeArg.typeArguments.params.length > 0) {
    return undefined;
  }
  const typeName = typeArg.typeName;
  return typeName.type === "Identifier" ? typeName.name : undefined;
};
export const resolveExportedTarget = (
  options: ResolveExportedTargetOptions,
): ExportedTargetResolution => {
  const { specifier, importedName, fromFile, resolver } = options;
  const resolved = resolver.resolveImportedTypeSource({
    specifier,
    importedName,
    fromFile,
  });
  if (resolved) {
    return {
      status: "resolved",
      filePath: resolved.filePath,
      typeName: resolved.typeName,
      deps: resolved.sourceFiles,
    };
  }
  const dependencyOptions = {
    specifier,
    importedName,
    fromFile,
  };
  const dependencyFiles = resolver.resolveImportedTypeDependencies(dependencyOptions);
  const unresolvedSourceFile = resolver.resolveImportPath({ specifier, fromFile });
  if (!unresolvedSourceFile) {
    return {
      status: "moduleUnresolved",
      typeName: importedName,
      deps: resolver.resolveMissingImportCandidates({ specifier, fromFile }),
    };
  }
  return {
    status: "moduleResolvedSymbolUnexported",
    filePath: unresolvedSourceFile,
    typeName: importedName,
    deps: dependencyFiles.length > 0 ? dependencyFiles : [unresolvedSourceFile],
  };
};
export const resolveTypeSource = (
  options: ResolveTypeSourceOptions,
): TypeSourceResolution | undefined => {
  const { typeName, typeImports, currentFile, resolver } = options;
  const imported = typeImports.get(typeName);
  if (!imported) return undefined;
  return {
    ...imported,
    target: resolveExportedTarget({
      specifier: imported.importSource,
      importedName: imported.importedName,
      fromFile: currentFile,
      resolver,
    }),
  };
};
