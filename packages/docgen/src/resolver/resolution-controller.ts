import type { StaticResolutionStatus } from "../builders/entry-builder";
import type { DocgenConfig } from "../public/config";
import type { DocEntry } from "../schema/doc-schema";
import type { ResolverDiagnostic } from "./module-resolver";
import type { ParsedSource } from "./parser";
import type { TypeResolver } from "./resolver";

import { buildStaticDocEntry } from "../builders/entry-builder";
export type ResolutionRequest = {
  parsed: ParsedSource;
  typeName: string;
  filePath: string;
  sourceText?: string;
};
export type SemanticFallbackRequest = ResolutionRequest & {
  staticEntry: DocEntry;
  staticStatus: StaticResolutionStatus;
};
export type SemanticFallbackResolver = (request: SemanticFallbackRequest) => DocEntry | undefined;
export type ResolutionFallbackReason =
  | "staticResolved"
  | "staticAnalysis"
  | "staticOpaque"
  | "semanticFallbackSucceeded"
  | "semanticFallbackUnavailable";
export type ResolutionResult = {
  /**
   * Static extraction status before any semantic replacement.
   */
  status: StaticResolutionStatus;
  /**
   * Final entry selected for schema assembly.
   */
  entry: DocEntry | undefined;
  /**
   * Whether the final entry came from TypeScript semantic fallback.
   */
  usedSemanticFallback: boolean;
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
  semanticFallback?: SemanticFallbackResolver;
};

export const resolveDocEntry = (options: ResolveDocEntryOptions): ResolutionResult => {
  const { request, config, resolver, semanticFallback } = options;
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
      ...staticResult,
      usedSemanticFallback: false,
      fallbackReason: getStaticFallbackReason({
        analysis: config.analysis,
        status: staticResult.status,
        hasEntry: Boolean(staticResult.entry),
      }),
      diagnostics: [...resolver.getDiagnostics(), ...staticResult.diagnostics],
    };
  }

  const semanticEntry = semanticFallback?.({
    ...request,
    staticEntry: staticResult.entry,
    staticStatus: staticResult.status,
  });
  if (!semanticEntry) {
    return {
      ...staticResult,
      usedSemanticFallback: false,
      fallbackReason: "semanticFallbackUnavailable",
      diagnostics: [...resolver.getDiagnostics(), ...staticResult.diagnostics],
    };
  }

  return {
    status: "resolved",
    entry: semanticEntry,
    usedSemanticFallback: true,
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
