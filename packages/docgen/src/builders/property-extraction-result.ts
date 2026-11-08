import type { DocgenConfig } from "../public/config";
import type { ResolverDiagnostic } from "../resolver/module-resolver";
import type { ParsedSource } from "../resolver/parser";
import type { DocProperty } from "../schema/doc-schema";

import { offsetToLocation } from "../utils/source-location";

const UNRESOLVED_PROPERTY_NAME = "__unresolved";

/**
 * Mutable state of one static entry extraction.
 */
export type StaticExtractionState = {
  semanticFallbackRequired: boolean;
  diagnostics: ResolverDiagnostic[];
};

/**
 * Source position of a type node whose properties static extraction could not produce.
 */
export type ExtractionSite = {
  parsed: ParsedSource;
  filePath: string;
  start: number;
};

export const createStaticExtractionState = (): StaticExtractionState => ({
  semanticFallbackRequired: false,
  diagnostics: [],
});

/**
 * Placeholder that marks an incomplete static extraction until semantic fallback replaces it.
 */
export const buildUnresolvedExtractionProperty = (
  text: string,
  site: ExtractionSite,
): DocProperty => ({
  name: UNRESOLVED_PROPERTY_NAME,
  type: { kind: "unresolved", text },
  optional: false,
  readonly: false,
  description: "",
  tags: {},
  defaultValue: undefined,
  source: offsetToLocation({ parsed: site.parsed, offset: site.start, filePath: site.filePath }),
});

export const isUnresolvedExtractionProperty = (property: DocProperty): boolean =>
  property.name === UNRESOLVED_PROPERTY_NAME && property.type.kind === "unresolved";

export const hasUnresolvedExtraction = (properties: DocProperty[]): boolean =>
  properties.some(isUnresolvedExtractionProperty);

export const filterUnresolvedExtractionProperties = (
  properties: DocProperty[],
  config: DocgenConfig,
): DocProperty[] =>
  config.analysis === "static"
    ? properties
    : properties.filter((property) => !isUnresolvedExtractionProperty(property));

/**
 * Records why static extraction intentionally stopped at `site` and returns its placeholder.
 */
export const stopExtraction = (
  state: StaticExtractionState,
  site: ExtractionSite,
  text: string,
  reason: "maxDepth" | "unsupportedUtility",
): DocProperty[] => {
  const source = offsetToLocation({
    parsed: site.parsed,
    offset: site.start,
    filePath: site.filePath,
  });
  const { filePath } = source;
  const reasonText =
    reason === "maxDepth"
      ? "configured maxDepth/static recursion limit"
      : "unsupported utility type";
  const message = `Static property extraction stopped at ${source.line}:${source.column} in ${filePath} because ${reasonText} was reached while evaluating ${text.trim() || "<unknown>"}.`;

  if (
    !state.diagnostics.some(
      (diagnostic) => diagnostic.filePath === filePath && diagnostic.message === message,
    )
  ) {
    state.diagnostics.push({ code: "static-extraction-incomplete", message, filePath });
  }
  return [buildUnresolvedExtractionProperty(text, site)];
};
