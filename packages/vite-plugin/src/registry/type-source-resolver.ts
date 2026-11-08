import type { DocgenProject } from "@synthfall/oxc-ts-docgen";

export type TypeSourceImportResolver = Pick<
  DocgenProject,
  | "resolveImportedTypeSource"
  | "resolveImportedTypeDependencies"
  | "resolveMissingImportCandidates"
  | "resolveImportPath"
>;

type ExportedTargetResolution =
  | {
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
    }
  | {
      status: "moduleUnresolved" | "symbolUnexported";
      /**
       * Files whose creation or change can make the target resolvable.
       */
      deps: string[];
    };

/**
 * Resolves `importedName` exported from `specifier` as seen from `fromFile`.
 */
export const resolveExportedTarget = (
  resolver: TypeSourceImportResolver,
  options: { specifier: string; importedName: string; fromFile: string },
): ExportedTargetResolution => {
  const resolved = resolver.resolveImportedTypeSource(options);
  if (resolved) {
    return {
      status: "resolved",
      filePath: resolved.filePath,
      typeName: resolved.typeName,
      deps: resolved.sourceFiles,
    };
  }
  const { specifier, fromFile } = options;
  const modulePath = resolver.resolveImportPath({ specifier, fromFile });
  if (!modulePath) {
    return {
      status: "moduleUnresolved",
      deps: resolver.resolveMissingImportCandidates({ specifier, fromFile }),
    };
  }
  const dependencyFiles = resolver.resolveImportedTypeDependencies(options);
  return {
    status: "symbolUnexported",
    deps: dependencyFiles.length > 0 ? dependencyFiles : [modulePath],
  };
};
