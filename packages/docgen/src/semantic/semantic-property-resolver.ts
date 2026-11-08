import type * as TypeScript from "typescript";

import type { DocgenConfig } from "../public/config";
import type { TypeResolver } from "../resolver/resolver";
import type { DocEntry, DocProperty, DocType } from "../schema/doc-schema";
import type { SemanticResolverContext } from "./semantic-doc-type-builder";

import { createUnionDocType, uniqueDocTypesBy } from "../model/doc-type-factory";
import { flattenUnion, mergeUnionProperties, unionOrFallback } from "../model/doc-type-utils";
import { isIgnoredTypeName } from "../resolver/ignored-types";
import { normalizePath } from "../utils/path-utils";
import { filterEntryProperties } from "../utils/prop-filter";
import { buildSemanticDocType, isSemanticObjectLikeType } from "./semantic-doc-type-builder";
import { buildSemanticProperty, shouldKeepSemanticProperty } from "./semantic-property-builder";
import { isProjectSemanticDeclaration } from "./semantic-source";

type TargetDeclaration =
  | TypeScript.InterfaceDeclaration
  | TypeScript.TypeAliasDeclaration
  | TypeScript.EnumDeclaration;
type BuildSemanticPropertiesOptions = {
  context: SemanticResolverContext;
  type: TypeScript.Type;
};

export const buildSemanticDocEntry = (options: {
  config: DocgenConfig;
  resolver: TypeResolver;
  filePath: string;
  typeName: string;
  sourceText?: string;
  staticEntry: DocEntry;
}): DocEntry | undefined => {
  const { config, resolver, filePath, typeName, sourceText, staticEntry } = options;
  if (sourceText !== undefined) {
    resolver.updateSemanticFile(filePath, sourceText);
  }

  const service = resolver.getSemanticService(filePath);
  const program = service.getProgram();
  const checker = program?.getTypeChecker();

  if (!program || !checker) {
    return undefined;
  }

  const rootFile = normalizePath(filePath);
  const sourceFile = program.getSourceFile(rootFile);

  if (!sourceFile) {
    return undefined;
  }

  const ts = service.getTypeScript();
  const declaration = findTargetDeclaration({
    ts,
    sourceFile,
    typeName,
  });

  if (!declaration) {
    return undefined;
  }

  const type = getDeclarationType({ ts, checker, declaration });

  if (!type) {
    return undefined;
  }

  const context: SemanticResolverContext = {
    ts,
    checker,
    rootFile,
    config,
  };

  if (!isSemanticObjectLikeType({ context, type })) {
    // Static properties mean the checker lost an object shape (for example through an
    // unresolved package type), so the static entry stays authoritative.
    if (staticEntry.properties.length > 0) {
      return undefined;
    }
    return {
      ...staticEntry,
      type: buildSemanticDocType({ context, type, depth: 0 }),
    };
  }

  const filteredSemanticProperties = buildSemanticProperties({ context, type }).filter((prop) =>
    shouldKeepSemanticProperty(prop, config),
  );
  const filteredProperties =
    staticEntry.type.kind === "union" && staticEntry.properties.length > 0
      ? mergeStaticAndSemanticUnionProperties({
          staticProperties: staticEntry.properties,
          semanticProperties: filteredSemanticProperties,
        })
      : filteredSemanticProperties;

  return filterEntryProperties({
    entry: {
      ...staticEntry,
      properties: filteredProperties,
      type:
        staticEntry.type.kind === "union"
          ? staticEntry.type
          : { kind: "object", properties: filteredProperties },
    },
    config,
    rootFile,
  });
};

const buildSemanticProperties = (options: BuildSemanticPropertiesOptions): DocProperty[] => {
  const { context, type } = options;
  if (!type.isUnion()) {
    return buildSemanticPropertiesForType({ context, type });
  }

  const properties: DocProperty[] = [];
  for (const member of type.types) {
    mergeUnionProperties(
      properties,
      buildSemanticPropertiesForType({ context, type: member }),
      normalizeUnionPropertyType,
    );
  }

  return properties;
};

const buildSemanticPropertiesForType = (options: BuildSemanticPropertiesOptions): DocProperty[] => {
  const { context, type } = options;
  return context.checker
    .getPropertiesOfType(type)
    .filter((symbol) => !isIgnoredSemanticPropertyContainer({ context, symbol }))
    .map((symbol) =>
      buildSemanticProperty({
        context,
        symbol,
      }),
    );
};

const isIgnoredSemanticPropertyContainer = (options: {
  context: SemanticResolverContext;
  symbol: TypeScript.Symbol;
}): boolean => {
  const { context, symbol } = options;
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
  const containerName = declaration ? findContainingTypeName({ context, declaration }) : undefined;
  return containerName
    ? isIgnoredTypeName({
        config: context.config,
        name: containerName,
        isProjectType: () => isProjectSemanticDeclaration(declaration),
      })
    : false;
};

const findContainingTypeName = (options: {
  context: SemanticResolverContext;
  declaration: TypeScript.Declaration;
}): string | undefined => {
  const { context } = options;
  let current: TypeScript.Node | undefined = options.declaration;

  while (current) {
    if (
      (context.ts.isInterfaceDeclaration(current) || context.ts.isTypeAliasDeclaration(current)) &&
      current.name
    ) {
      return current.name.text;
    }
    current = current.parent;
  }

  return undefined;
};

const mergeStaticAndSemanticUnionProperties = (options: {
  staticProperties: DocProperty[];
  semanticProperties: DocProperty[];
}): DocProperty[] => {
  const { staticProperties, semanticProperties } = options;
  const semanticPropertiesByName = new Map(
    semanticProperties.map((property) => [property.name, property]),
  );
  const staticNames = new Set(staticProperties.map((property) => property.name));
  const mergedStaticProperties = staticProperties.map((property) => {
    const semanticProperty = semanticPropertiesByName.get(property.name);
    if (!semanticProperty) {
      return normalizeUnionPropertyType(property);
    }

    return normalizeUnionPropertyType({
      ...semanticProperty,
      description: semanticProperty.description || property.description,
      tags: { ...property.tags, ...semanticProperty.tags },
      defaultValue: semanticProperty.defaultValue ?? property.defaultValue,
    });
  });
  const semanticOnlyProperties = semanticProperties.filter((property) => {
    return !staticNames.has(property.name);
  });

  return [...mergedStaticProperties, ...semanticOnlyProperties.map(normalizeUnionPropertyType)];
};

const normalizeUnionPropertyType = (property: DocProperty): DocProperty => {
  return {
    ...property,
    type: normalizeMergedUnionDocType(property.type, property.optional),
  };
};

const normalizeMergedUnionDocType = (type: DocType, optional: boolean): DocType => {
  if (type.kind !== "union") {
    return type;
  }

  const kept = type.members.filter(
    (member) =>
      !(
        member.kind === "intrinsic" &&
        (member.name === "never" || (optional && member.name === "undefined"))
      ),
  );
  const withoutNarrowing = kept.filter((member) => !isNarrowingUtilityReference(member));
  const members = uniqueDocTypesBy(
    withoutNarrowing.length > 0 ? withoutNarrowing : kept,
    structuralDocTypeFingerprint,
  );
  return unionOrFallback(flattenUnion(createUnionDocType(members)), type);
};

const isNarrowingUtilityReference = (type: DocType): boolean => {
  return type.kind === "reference" && (type.name === "Extract" || type.name === "Exclude");
};

const structuralDocTypeFingerprint = (type: DocType): string => {
  return JSON.stringify(type, (key: string, value: unknown) => {
    if (
      key === "target" ||
      key === "source" ||
      key === "description" ||
      key === "tags" ||
      key === "defaultValue"
    ) {
      return undefined;
    }
    return value;
  });
};

const findTargetDeclaration = (options: {
  ts: typeof TypeScript;
  sourceFile: TypeScript.SourceFile;
  typeName: string;
}): TargetDeclaration | undefined => {
  const { ts, sourceFile, typeName } = options;

  for (const statement of sourceFile.statements) {
    if (
      (ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isEnumDeclaration(statement)) &&
      statement.name.text === typeName
    ) {
      return statement;
    }
  }

  return undefined;
};

const getDeclarationType = (options: {
  ts: typeof TypeScript;
  checker: TypeScript.TypeChecker;
  declaration: TargetDeclaration;
}): TypeScript.Type | undefined => {
  const { ts, checker, declaration } = options;

  if (ts.isTypeAliasDeclaration(declaration)) {
    return checker.getTypeFromTypeNode(declaration.type);
  }

  return checker.getTypeAtLocation(declaration.name);
};
