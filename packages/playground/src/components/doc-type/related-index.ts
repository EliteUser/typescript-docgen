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

export const getVariants = (type: DocType, related: RelatedIndex): DocEntry[] => {
  if (type.kind !== "union" || type.members.length < 2) {
    return [];
  }

  const variants = new Set<DocEntry>();

  for (const member of type.members) {
    if (member.kind !== "reference" || !member.target || member.typeArguments?.length) {
      return [];
    }

    const entry = related.byTarget.get(targetKey(member.target.filePath, member.target.name));

    if (
      !entry ||
      entry.kind === "enum" ||
      !entry.properties.length ||
      entry.typeParameters.length ||
      variants.has(entry)
    ) {
      return [];
    }

    variants.add(entry);
  }

  return [...variants];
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
