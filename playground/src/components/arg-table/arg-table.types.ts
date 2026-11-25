import type { DocProperty } from "@synthfall/typescript-docgen";

import type { RelatedIndex } from "../doc-type";

export type ArgTableProps = {
  properties: DocProperty[];
  related: RelatedIndex;
};
