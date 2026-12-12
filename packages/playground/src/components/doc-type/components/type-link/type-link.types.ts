import type { DocEntry } from "@synthfall/typescript-docgen";

import type { RelatedIndex } from "../../related-index";

export type TypeLinkProps = {
  label: string;
  entry: Pick<DocEntry, "name" | "properties" | "type"> & {
    kind: string;
    description?: string;
  };
  related: RelatedIndex;
};
