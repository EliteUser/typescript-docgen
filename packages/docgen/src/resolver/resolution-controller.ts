import type { StaticResolutionStatus } from "../builders/entry-builder";
import type { DocgenConfig } from "../public/config";
import type { DocEntry } from "../schema/doc-schema";
import type { ResolverDiagnostic } from "./module-resolver";
import type { ParsedSource } from "./parser";
import type { TypeResolver } from "./resolver";

import { buildStaticDocEntry } from "../builders/entry-builder";
import { buildSemanticDocEntry } from "../semantic/semantic-property-resolver";
type ResolutionRequest = {
  parsed: ParsedSource;
  typeName: string;
  filePath: string;
  sourceText?: string;
};
export type ResolutionFallbackReason =
  | "staticResolved"
  | "staticAnalysis"
  | "staticOpaque"
  | "semanticFallbackSucceeded"
  | "semanticFallbackUnavailable";
export type ResolutionResult = {
  /**
   * Final entry selected for schema assembly.
   */
  entry: DocEntry | undefined;
  /**
   * Traceable reason explaining the static/semantic path taken.
   */
  fallbackReason: ResolutionFallbackReason;
  /**
   * Static extraction diagnostics for the selected outcome.
   */
  diagnostics: ResolverDiagnostic[];
};

export const resolveDocEntry = (options: {
  request: ResolutionRequest;
  config: DocgenConfig;
  resolver: TypeResolver;
}): ResolutionResult => {
  const { request, config, resolver } = options;
  const staticResult = buildStaticDocEntry({
    parsed: request.parsed,
    typeName: request.typeName,
    filePath: request.filePath,
    config,
    resolver,
  });
  if (
    config.analysis !== "hybrid" ||
    staticResult.status !== "semanticFallbackRequired" ||
    !staticResult.entry
  ) {
    return {
      entry: staticResult.entry,
      fallbackReason: getStaticFallbackReason({
        analysis: config.analysis,
        status: staticResult.status,
        hasEntry: Boolean(staticResult.entry),
      }),
      diagnostics: staticResult.diagnostics,
    };
  }

  const { entry: semanticEntry, diagnostics } = buildSemanticDocEntry({
    config,
    resolver,
    filePath: request.filePath,
    typeName: request.typeName,
    sourceText: request.sourceText,
  });
  // Static properties with no object shape on the checker side mean the checker lost it (for
  // example through an unresolved package type), so the static entry stays authoritative.
  if (
    !semanticEntry ||
    (semanticEntry.properties.length === 0 &&
      staticResult.entry.properties.length > 0 &&
      semanticEntry.type.kind !== "object")
  ) {
    return {
      entry: staticResult.entry,
      fallbackReason: "semanticFallbackUnavailable",
      diagnostics: staticResult.diagnostics,
    };
  }

  return {
    entry: semanticEntry,
    fallbackReason: "semanticFallbackSucceeded",
    diagnostics,
  };
};
const getStaticFallbackReason = (options: {
  analysis: DocgenConfig["analysis"];
  status: StaticResolutionStatus;
  hasEntry: boolean;
}): ResolutionFallbackReason => {
  const { analysis, status, hasEntry } = options;
  if (analysis === "static" && status === "semanticFallbackRequired") {
    return "staticAnalysis";
  }
  if (!hasEntry || status === "opaque") {
    return "staticOpaque";
  }
  return "staticResolved";
};
