import type { DocgenConfig } from "../public/config";
import type { DocProperty } from "../schema/doc-schema";

import { isExternalPath } from "./semantic-source";

type ShouldKeepSemanticPropertyOptions = {
  /**
   * Semantic property candidate before nested filtering.
   */
  prop: DocProperty;
  config: Pick<DocgenConfig, "externalTypes">;
};

export const shouldKeepSemanticProperty = (options: ShouldKeepSemanticPropertyOptions): boolean => {
  const { prop, config } = options;
  return config.externalTypes === "resolve" || !isExternalPath(prop.source.filePath);
};
