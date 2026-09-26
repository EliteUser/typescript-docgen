import type { StaticResolutionStatus } from "../builders/entry-builder";
import type { DocgenConfig } from "../public/config";
import type { DocEntry } from "../schema/doc-schema";
import type { ResolverDiagnostic } from "./module-resolver";
import type { ParsedSource } from "./parser";
import type { TypeResolver } from "./resolver";

import { buildStaticDocEntry } from "../builders/entry-builder";
import { buildSemanticDocEntry } from "../semantic/semantic-property-resolver";
export type ResolutionRequest = {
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
   * Resolver and semantic setup diagnostics visible when this outcome was produced.
   */
  diagnostics: ResolverDiagnostic[];
};
type ResolveDocEntryOptions = {
  request: ResolutionRequest;
  config: DocgenConfig;
  resolver: TypeResolver;
};

export const resolveDocEntry = (options: ResolveDocEntryOptions): ResolutionResult => {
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
      diagnostics: [...resolver.getDiagnostics(), ...staticResult.diagnostics],
    };
  }

  const semanticEntry = buildSemanticDocEntry({
    config,
    resolver,
    filePath: request.filePath,
    typeName: request.typeName,
    sourceText: request.sourceText,
    staticEntry: staticResult.entry,
  });
  if (!semanticEntry) {
    return {
      entry: staticResult.entry,
      fallbackReason: "semanticFallbackUnavailable",
      diagnostics: [...resolver.getDiagnostics(), ...staticResult.diagnostics],
    };
  }

  return {
    entry: semanticEntry,
    fallbackReason: "semanticFallbackSucceeded",
    diagnostics: resolver.getDiagnostics(),
  };
};
type GetStaticFallbackReasonOptions = {
  analysis: DocgenConfig["analysis"];
  status: StaticResolutionStatus;
  hasEntry: boolean;
};
const getStaticFallbackReason = (
  options: GetStaticFallbackReasonOptions,
): ResolutionFallbackReason => {
  const { analysis, status, hasEntry } = options;
  if (analysis === "static" && status === "semanticFallbackRequired") {
    return "staticAnalysis";
  }
  if (!hasEntry || status === "opaque") {
    return "staticOpaque";
  }
  return "staticResolved";
};
