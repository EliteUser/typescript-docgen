import type { DocType } from "@synthfall/typescript-docgen";

import type { RelatedIndex } from "./related-index";

export type DocTypeViewProps = {
  type: DocType;
  related: RelatedIndex;
};
