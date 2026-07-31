import type { DocgenConfig, PropFilterContext } from "../public/config";
import type { DocEntry, DocProperty } from "../schema/doc-schema";

import { mapDocType } from "../model/doc-type-traversal";
import { normalizePath } from "./path-utils";
export const filterEntryProperties = (input: {
  entry: DocEntry;
  config: DocgenConfig;
  rootFile: string;
  inheritedNames?: Set<string>;
}): DocEntry => {
  const { entry, config, rootFile: inputRootFile, inheritedNames } = input;
  const rootFile = normalizePath(inputRootFile);
  const mapNestedType = (type: DocProperty["type"]): DocProperty["type"] =>
    mapDocType(type, (candidate) => {
      if (candidate.kind !== "object") {
        return candidate;
      }

      return {
        ...candidate,
        properties: candidate.properties.filter((prop) =>
          shouldKeepProperty({
            prop,
            config,
            propertyName: prop.name,
            ownerName: entry.name,
            ownerKind: entry.kind,
            sourceFile: normalizePath(prop.source.filePath),
            rootFile,
            inherited: false,
            external: normalizePath(prop.source.filePath) !== rootFile,
            tags: prop.tags,
          }),
        ),
      };
    });
  const properties = entry.properties
    .filter((prop) =>
      shouldKeepProperty({
        prop,
        config,
        propertyName: prop.name,
        ownerName: entry.name,
        ownerKind: entry.kind,
        sourceFile: normalizePath(prop.source.filePath),
        rootFile,
        inherited: inheritedNames?.has(prop.name) ?? false,
        external: normalizePath(prop.source.filePath) !== rootFile,
        tags: prop.tags,
      }),
    )
    .map((prop) => ({ ...prop, type: mapNestedType(prop.type) }));
  const type =
    entry.type.kind === "object"
      ? { ...entry.type, properties }
      : entry.kind === "enum" && entry.type.kind === "union"
        ? { ...entry.type, members: properties.map((prop) => prop.type) }
        : mapNestedType(entry.type);
  return { ...entry, properties, type };
};
const shouldKeepProperty = (
  input: {
    prop: DocProperty;
    config: DocgenConfig;
  } & PropFilterContext,
): boolean => {
  const { prop, config, ...context } = input;
  if (config.skipPropsWithName.includes(prop.name)) {
    return false;
  }
  if (
    config.skipPropsWithoutDoc &&
    prop.description.trim() === "" &&
    Object.keys(prop.tags).length === 0
  ) {
    return false;
  }
  if (config.skipPropsFromExternalFiles && context.external) {
    return false;
  }
  if (config.propFilter && !config.propFilter(prop, context)) {
    return false;
  }
  return true;
};
