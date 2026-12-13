import type * as TypeScript from "typescript";

import type { DocgenConfig } from "../config";
import type { DocFnParam, DocProperty, DocType } from "../schema";
import type { SemanticResolverContext } from "./semantic-doc-type-builder.types";
import type { JSDocData } from "./semantic-source.types";

import { flattenUnion, normalizeBooleanLiteralUnion, removeIntrinsicUnionMembers } from "../model";
import { isExternalPath } from "../utils";
import {
  buildSemanticDocType,
  declarationOrderKey,
  getOrderedUnionMembers,
} from "./semantic-doc-type-builder";
import {
  getSemanticJSDoc,
  isProjectSemanticDeclaration,
  isReadonlyProperty,
  isRestParameter,
  semanticSourceLocation,
} from "./semantic-source";
import { buildPropertyTypeAnnotation } from "./semantic-type-annotation";

type BuildSemanticPropertyOptions = {
  context: SemanticResolverContext;
  candidate: SemanticPropertyCandidate;
  depth?: number;
};

type BuildSemanticObjectPropertiesOptions = {
  context: SemanticResolverContext;
  type: TypeScript.Type;
  depth: number;
};

type BuildSemanticFnParamOptions = {
  context: SemanticResolverContext;
  symbol: TypeScript.Symbol;
  depth: number;
};

/**
 * Package declarations stay out of semantic output unless external types resolve.
 */
export const shouldKeepSemanticProperty = (
  prop: DocProperty,
  config: Pick<DocgenConfig, "externalTypes">,
): boolean => {
  return config.externalTypes === "resolve" || !isExternalPath(prop.source.filePath);
};

type SemanticPropertyCandidate = {
  /**
   * The merged property symbol the checker reports for the owning type.
   */
  symbol: TypeScript.Symbol;

  /**
   * Every declaration of the property, including ones the merged symbol hides, project ones first.
   */
  declarations: TypeScript.Declaration[];
};

/**
 * Lists the properties of a type in a stable order: parents before own properties, intersection
 * members as authored. `getPropertiesOfType` alone is neither stable nor complete: mapped keys
 * follow type ids, and a parent's declaration hides the same property of later parents.
 */
export const getSemanticPropertyCandidates = (
  context: SemanticResolverContext,
  type: TypeScript.Type,
): SemanticPropertyCandidate[] => {
  const declared = collectDeclaredProperties(context, type);
  const order = new Map([...declared.keys()].map((name, index) => [name, index]));
  const rank = (candidate: SemanticPropertyCandidate): number => {
    return order.get(candidate.symbol.getName()) ?? order.size;
  };

  return context.checker
    .getPropertiesOfType(type)
    .map((symbol) => {
      const related = declared.get(symbol.getName()) ?? [];
      const declarations = [
        ...new Set([
          ...(symbol.valueDeclaration ? [symbol.valueDeclaration] : []),
          ...[symbol, ...related].flatMap((item) => {
            return item.declarations ?? [];
          }),
        ]),
      ];

      return {
        symbol,
        declarations: [
          ...declarations.filter(isProjectSemanticDeclaration),
          ...declarations.filter((declaration) => !isProjectSemanticDeclaration(declaration)),
        ],
      };
    })
    .sort((first, second) => rank(first) - rank(second));
};

type DeclaredProperties = Map<string, TypeScript.Symbol[]>;

const mergeDeclaredProperties = (target: DeclaredProperties, source: DeclaredProperties): void => {
  for (const [name, symbols] of source) {
    target.set(name, [...(target.get(name) ?? []), ...symbols]);
  }
};

const collectDeclaredProperties = (
  context: SemanticResolverContext,
  type: TypeScript.Type,
): DeclaredProperties => {
  const { ts, checker } = context;
  const collected: DeclaredProperties = new Map();

  if (type.isUnionOrIntersection()) {
    const members =
      type.flags & ts.TypeFlags.Union
        ? getOrderedUnionMembers(context, type as TypeScript.UnionType)
        : type.types;

    for (const member of members) {
      mergeDeclaredProperties(collected, collectDeclaredProperties(context, member));
    }

    return collected;
  }

  const properties = checker.getPropertiesOfType(type);
  const objectFlags =
    type.flags & ts.TypeFlags.Object ? (type as TypeScript.ObjectType).objectFlags : 0;
  const target =
    objectFlags & ts.ObjectFlags.Reference ? (type as TypeScript.TypeReference).target : type;

  if (target.isClassOrInterface()) {
    const members = target.symbol.members;
    const own = properties.filter((property) => members?.has(property.escapedName));

    for (const base of checker.getBaseTypes(target)) {
      mergeDeclaredProperties(collected, collectDeclaredProperties(context, base));
    }

    for (const property of own) {
      collected.delete(property.getName());
      collected.set(property.getName(), [property]);
    }

    return collected;
  }

  const ordered =
    objectFlags & ts.ObjectFlags.Mapped
      ? [...properties].sort(compareMappedProperties)
      : properties;

  for (const property of ordered) {
    collected.set(property.getName(), [property]);
  }

  return collected;
};

const mappedPropertyKey = (property: TypeScript.Symbol): string => {
  const declaration = property.declarations?.[0];

  return `${declaration ? declarationOrderKey(declaration) : "\uffff"}\0${property.getName()}`;
};

const compareMappedProperties = (first: TypeScript.Symbol, second: TypeScript.Symbol): number => {
  const [firstKey, secondKey] = [mappedPropertyKey(first), mappedPropertyKey(second)];

  return firstKey < secondKey ? -1 : firstKey > secondKey ? 1 : 0;
};

/**
 * JSDoc comes from one project declaration: the last one when intersection members override each
 * other, the first one when parents do, because a parent's declaration hides later parents. An
 * override without `@default` keeps the value it overrides, because that value still applies.
 */
const getPropertyJSDoc = (
  context: SemanticResolverContext,
  candidate: SemanticPropertyCandidate,
): JSDocData => {
  const { ts, checker } = context;
  const { symbol, declarations } = candidate;
  const read = (declaration: TypeScript.Declaration | undefined): JSDocData => {
    const name = declaration && ts.getNameOfDeclaration(declaration);
    const subject = (name && checker.getSymbolAtLocation(name)) ?? symbol;

    return getSemanticJSDoc({
      context,
      subject,
    });
  };
  const covered = symbol.declarations ?? [];
  const overriding = declarations.every((declaration) => covered.includes(declaration))
    ? [...covered].reverse()
    : declarations;
  const project = overriding.filter(isProjectSemanticDeclaration);
  const withJSDoc = project.filter(
    (declaration) => ts.getJSDocCommentsAndTags(declaration).length > 0,
  );
  const jsdoc = read(withJSDoc[0] ?? project[0]);

  if (jsdoc.defaultValue !== undefined) {
    return jsdoc;
  }

  const overridden =
    withJSDoc
      .slice(1)
      .map(read)
      .find(({ defaultValue }) => defaultValue !== undefined) ?? findParentDefault(context, symbol);

  return overridden
    ? {
        ...jsdoc,
        defaultValue: overridden.defaultValue,
        tags: {
          ...jsdoc.tags,
          default: overridden.tags.default,
        },
      }
    : jsdoc;
};

const findParentDefault = (
  context: SemanticResolverContext,
  symbol: TypeScript.Symbol,
): JSDocData | undefined => {
  const { ts, checker } = context;

  for (const declaration of symbol.declarations ?? []) {
    if (!ts.isInterfaceDeclaration(declaration.parent)) {
      continue;
    }

    const owner = checker.getTypeAtLocation(declaration.parent);

    for (const base of owner.isClassOrInterface() ? checker.getBaseTypes(owner) : []) {
      const parent = checker.getPropertyOfType(base, symbol.getName());

      if (!parent) {
        continue;
      }

      const jsdoc = getSemanticJSDoc({
        context,
        subject: parent,
      });
      const found = jsdoc.defaultValue !== undefined ? jsdoc : findParentDefault(context, parent);

      if (found) {
        return found;
      }
    }
  }

  return undefined;
};

/**
 * A symbol key reads as authored (`[Symbol.iterator]`): the checker names it `__@iterator@7`, with
 * an id that changes with the other declarations of the program.
 */
export const getSemanticPropertyName = (
  ts: typeof TypeScript,
  symbol: TypeScript.Symbol,
): string => {
  if (String(symbol.escapedName).startsWith("__@")) {
    for (const declaration of symbol.declarations ?? []) {
      const name = ts.getNameOfDeclaration(declaration);

      if (name && ts.isComputedPropertyName(name)) {
        return name.getText(declaration.getSourceFile());
      }
    }
  }

  return symbol.getName();
};

export const buildSemanticProperty = (options: BuildSemanticPropertyOptions): DocProperty => {
  const { context, candidate } = options;

  const { symbol, declarations } = candidate;
  const depth = options.depth ?? 0;
  const type = context.checker.getTypeOfSymbol(symbol);
  const jsdoc = getPropertyJSDoc(context, candidate);
  const isOptional = Boolean(symbol.flags & context.ts.SymbolFlags.Optional);
  const annotationType = buildPropertyTypeAnnotation({
    context,
    declarations,
    type,
    depth,
  });
  const docType =
    annotationType ??
    buildSemanticDocType({
      context,
      type,
      depth,
    });
  /* `-?` removes the `undefined` that the declaration still has in its authored type. */
  const hasStaleUndefined =
    flattenUnion(docType).some((member) => {
      return member.kind === "intrinsic" && member.name === "undefined";
    }) && !context.checker.isTypeAssignableTo(context.checker.getUndefinedType(), type);
  const declaration = declarations[0];
  const source = declaration
    ? semanticSourceLocation(declaration)
    : {
        filePath: context.rootFile,
        line: 1,
        column: 0,
      };

  return {
    name: getSemanticPropertyName(context.ts, symbol),
    type: isOptional || hasStaleUndefined ? removeUndefinedFromDocType(docType) : docType,
    optional: isOptional,
    readonly: isReadonlyProperty(context.ts, symbol, declaration),
    description: jsdoc.description,
    tags: jsdoc.tags,
    defaultValue: jsdoc.defaultValue,
    source,
  };
};

const removeUndefinedFromDocType = (type: DocType): DocType => {
  return normalizeBooleanLiteralUnion(
    removeIntrinsicUnionMembers({
      type,
      names: ["undefined"],
      emptyFallback: {
        kind: "intrinsic",
        name: "undefined",
      },
    }),
  );
};

export const buildSemanticObjectProperties = (
  options: BuildSemanticObjectPropertiesOptions,
): DocProperty[] | undefined => {
  const { context, type, depth } = options;

  const properties = getSemanticPropertyCandidates(context, type)
    .map((candidate) => {
      return buildSemanticProperty({
        context,
        candidate,
        depth,
      });
    })
    .filter((prop) => shouldKeepSemanticProperty(prop, context.config));

  return properties.length > 0 ? properties : undefined;
};

export const buildSemanticFnParam = (options: BuildSemanticFnParamOptions): DocFnParam => {
  const { context, symbol, depth } = options;

  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
  const type = declaration
    ? context.checker.getTypeOfSymbolAtLocation(symbol, declaration)
    : context.checker.getAnyType();
  const annotationType = declaration
    ? buildPropertyTypeAnnotation({
        context,
        declarations: [declaration],
        type,
        depth,
      })
    : undefined;
  const docType =
    annotationType ??
    buildSemanticDocType({
      context,
      type,
      depth,
    });
  const isOptional = Boolean(
    declaration &&
    context.ts.isParameter(declaration) &&
    context.checker.isOptionalParameter(declaration),
  );

  return {
    name: symbol.getName(),
    type: isOptional ? removeUndefinedFromDocType(docType) : docType,
    optional: isOptional,
    rest: isRestParameter(context.ts, declaration),
  };
};
