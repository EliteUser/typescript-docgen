import type { DocEntry, DocType } from "@synthfall/typescript-docgen";

export type RelatedIndex = {
  byTarget: Map<string, DocEntry>;

  /**
   * Only names shared by no other related entry, so a name fallback cannot pick the wrong type.
   */
  byName: Map<string, DocEntry>;
};

const targetKey = (filePath: string, typeName: string): string => {
  return `${filePath}:${typeName}`;
};

export const buildRelatedIndex = (related: DocEntry[] = []): RelatedIndex => {
  const byTarget = new Map<string, DocEntry>();
  const byName = new Map<string, DocEntry>();
  const ambiguousNames = new Set<string>();

  for (const entry of related) {
    byTarget.set(targetKey(entry.source.filePath, entry.name), entry);

    if (byName.has(entry.name)) {
      ambiguousNames.add(entry.name);
    }

    byName.set(entry.name, entry);
  }

  for (const name of ambiguousNames) {
    byName.delete(name);
  }

  return {
    byTarget,
    byName,
  };
};

export const findRelatedEntry = (
  reference: Extract<DocType, { kind: "reference" }>,
  related: RelatedIndex,
): DocEntry | undefined => {
  const { byTarget, byName } = related;

  return (
    (reference.target &&
      byTarget.get(targetKey(reference.target.filePath, reference.target.name))) ||
    byName.get(reference.name)
  );
};
