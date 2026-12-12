import type * as TypeScript from "typescript";

import type { DocType } from "../schema";
import type { SemanticResolverContext } from "./semantic-doc-type-builder.types";

import {
  createArrayDocType,
  createIntrinsicDocType,
  createIntersectionDocType,
  createLiteralDocType,
  createPrimitiveDocType,
  createScalarDocType,
  createTupleDocType,
  createUnionDocType,
  createUnresolvedDocType,
} from "../model";
import { isExternalPath } from "../utils";
import { buildSemanticFnParam, buildSemanticObjectProperties } from "./semantic-property-builder";
import { buildSemanticReference } from "./semantic-reference";
import { isProjectSemanticDeclaration } from "./semantic-source";

type IsSemanticObjectLikeTypeOptions = {
  context: SemanticResolverContext;
  type: TypeScript.Type;
};

type BuildSemanticDocTypeOptions = {
  context: SemanticResolverContext;
  type: TypeScript.Type;
  depth: number;
};

type BuildNamedDocTypeOptions = {
  context: SemanticResolverContext;
  type: TypeScript.Type;
  depth: number;
  symbol: TypeScript.Symbol | undefined;
  name: string;
};

type GetSemanticTypeArgumentsOptions = {
  context: SemanticResolverContext;
  type: TypeScript.Type;
};

export const isSemanticObjectLikeType = (options: IsSemanticObjectLikeTypeOptions): boolean => {
  const { context, type } = options;

  if (type.flags & context.ts.TypeFlags.NonPrimitive) {
    return true;
  }

  if (type.flags & context.ts.TypeFlags.Object) {
    return (
      !context.checker.isArrayType(type) &&
      !context.checker.isTupleType(type) &&
      type.getCallSignatures().length === 0
    );
  }

  if (type.isIntersection()) {
    return type.types.some((member) => {
      return isSemanticObjectLikeType({
        context,
        type: member,
      });
    });
  }

  if (type.isUnion()) {
    return type.types.every((member) => {
      return isSemanticObjectLikeType({
        context,
        type: member,
      });
    });
  }

  return false;
};

export const buildSemanticDocType = (options: BuildSemanticDocTypeOptions): DocType => {
  const { context, type, depth } = options;

  const flags = context.ts.TypeFlags;
  const scalars: [TypeScript.TypeFlags, string][] = [
    [flags.String, "string"],
    [flags.Number, "number"],
    [flags.Boolean, "boolean"],
    [flags.BigInt, "bigint"],
    [flags.ESSymbol, "symbol"],
    [flags.NonPrimitive, "object"],
    [flags.Any, "any"],
    [flags.Unknown, "unknown"],
    [flags.Never, "never"],
    [flags.Void, "void"],
    [flags.Null, "null"],
    [flags.Undefined, "undefined"],
  ];
  const scalarName = scalars.find(([flag]) => type.flags & flag)?.[1];

  if (scalarName) {
    return createScalarDocType(scalarName);
  }

  if (type.isStringLiteral()) {
    return createLiteralDocType(`'${type.value}'`);
  }

  if (type.isNumberLiteral()) {
    return createLiteralDocType(String(type.value));
  }

  if (type.flags & (flags.BooleanLiteral | flags.BigIntLiteral)) {
    return createLiteralDocType(context.checker.typeToString(type));
  }

  if (isBooleanLiteralUnion(context.ts, type)) {
    return createPrimitiveDocType("boolean");
  }

  if (depth > context.config.maxDepth) {
    /*
     * Past the limit a named type stays a reference; anything that would expand, which a cyclic type
     * would do forever, becomes text.
     */
    const named =
      type.aliasSymbol ??
      (context.checker.isArrayType(type) || context.checker.isTupleType(type)
        ? undefined
        : type.symbol);
    const name = named?.getName();

    return name && !name.startsWith("__")
      ? buildNamedDocType({
          context,
          type,
          depth,
          symbol: named,
          name,
        })
      : createUnresolvedDocType(context.checker.typeToString(type));
  }

  if (type.isUnionOrIntersection() && isProjectAlias(context, type)) {
    return buildNamedDocType({
      context,
      type,
      depth,
      symbol: type.aliasSymbol,
      name: type.aliasSymbol?.getName() ?? "",
    });
  }

  if (type.isUnion()) {
    const members = getOrderedUnionMembers(context, type).map((member) => {
      return buildSemanticDocType({
        context,
        type: member,
        depth: depth + 1,
      });
    });

    return createUnionDocType(members);
  }

  if (type.isIntersection()) {
    const members = type.types.map((member) => {
      return buildSemanticDocType({
        context,
        type: member,
        depth: depth + 1,
      });
    });

    return createIntersectionDocType(members);
  }

  if (context.checker.isTupleType(type)) {
    const elements = context.checker
      .getTypeArguments(type as TypeScript.TypeReference)
      .map((element) => {
        return buildSemanticDocType({
          context,
          type: element,
          depth: depth + 1,
        });
      });

    return createTupleDocType(elements);
  }

  if (context.checker.isArrayType(type)) {
    const elementType = getFirstTypeArgument(type);

    return createArrayDocType(
      elementType
        ? buildSemanticDocType({
            context,
            type: elementType,
            depth: depth + 1,
          })
        : createIntrinsicDocType("unknown"),
    );
  }

  const functionTypes = type.getCallSignatures().map((callSignature): DocType => {
    return {
      kind: "function",
      parameters: callSignature.parameters.map((parameter) => {
        return buildSemanticFnParam({
          context,
          symbol: parameter,
          depth: depth + 1,
        });
      }),
      returnType: buildSemanticDocType({
        context,
        type: context.checker.getReturnTypeOfSignature(callSignature),
        depth: depth + 1,
      }),
    };
  });

  if (functionTypes.length > 0) {
    return functionTypes.length === 1 ? functionTypes[0] : createIntersectionDocType(functionTypes);
  }

  const symbol = type.aliasSymbol ?? type.symbol;
  const name = symbol?.getName();

  if (name && !name.startsWith("__")) {
    return buildNamedDocType({
      context,
      type,
      depth,
      symbol,
      name,
    });
  }

  const properties = context.checker.getPropertiesOfType(type);

  if (properties.length > 0 && type.flags & context.ts.TypeFlags.Object) {
    const objectProperties = buildSemanticObjectProperties({
      context,
      type,
      depth: depth + 1,
    });

    if (objectProperties) {
      return {
        kind: "object",
        properties: objectProperties,
      };
    }
  }

  return createUnresolvedDocType(context.checker.typeToString(type));
};

/**
 * The checker sorts union members by type id, which depends on what it visited first. Returns the
 * authored order when the union is a plain alias, and otherwise an order derived from the members.
 */
export const getOrderedUnionMembers = (
  context: SemanticResolverContext,
  type: TypeScript.UnionType,
): TypeScript.Type[] => {
  const authored = getAuthoredUnionMembers(context, type);

  if (authored) {
    return authored;
  }

  const keyed = type.types.map((member) => {
    return {
      member,
      key: unionMemberKey(context, member),
    };
  });

  return keyed
    .sort(({ key: first }, { key: second }) => {
      if (first.rank !== second.rank) {
        return first.rank - second.rank;
      }

      if (typeof first.value === "number" && typeof second.value === "number") {
        return first.value - second.value;
      }

      return compareStrings(String(first.value), String(second.value));
    })
    .map(({ member }) => member);
};

const compareStrings = (first: string, second: string): number => {
  return first < second ? -1 : first > second ? 1 : 0;
};

const getAuthoredUnionMembers = (
  context: SemanticResolverContext,
  type: TypeScript.UnionType,
): TypeScript.Type[] | undefined => {
  const { ts, checker } = context;
  const declaration = type.aliasSymbol?.declarations?.find(ts.isTypeAliasDeclaration);

  if (!declaration || type.aliasTypeArguments?.length || !ts.isUnionTypeNode(declaration.type)) {
    return undefined;
  }

  const members = declaration.type.types.flatMap((node) => {
    const member = checker.getTypeFromTypeNode(node);

    return member.isUnion() ? getOrderedUnionMembers(context, member) : [member];
  });
  /* Subtype reduction and `never` make the node differ from the type; trust the type then. */
  const authored = [...new Set(members)];

  return authored.length === type.types.length &&
    authored.every((member) => type.types.includes(member))
    ? authored
    : undefined;
};

const unionMemberKey = (
  context: SemanticResolverContext,
  member: TypeScript.Type,
): {
  rank: number;
  value: string | number;
} => {
  const { ts, checker } = context;

  /* Intrinsic types have ids fixed at checker creation, so their relative order is stable already. */
  if (
    member.flags &
    (ts.TypeFlags.Any |
      ts.TypeFlags.Unknown |
      ts.TypeFlags.String |
      ts.TypeFlags.Number |
      ts.TypeFlags.BigInt |
      ts.TypeFlags.ESSymbol |
      ts.TypeFlags.Void |
      ts.TypeFlags.Undefined |
      ts.TypeFlags.Null |
      ts.TypeFlags.Never |
      ts.TypeFlags.BooleanLiteral |
      ts.TypeFlags.NonPrimitive)
  ) {
    return {
      rank: 0,
      value: "",
    };
  }

  if (member.isStringLiteral() || member.isNumberLiteral()) {
    return {
      rank: 1,
      value: member.value,
    };
  }

  const text = checker.typeToString(member);
  const declaration = (member.aliasSymbol ?? member.symbol)?.declarations?.[0];

  return declaration
    ? {
        rank: 2,
        value: `${declarationOrderKey(declaration)}\0${text}`,
      }
    : {
        rank: 3,
        value: text,
      };
};

/**
 * A key that sorts declarations by file and then by position. Project files come first and packages
 * go by their path inside `node_modules`, so the order does not depend on where they are
 * installed.
 */
export const declarationOrderKey = (declaration: TypeScript.Declaration): string => {
  const { fileName } = declaration.getSourceFile();
  const file = `${isExternalPath(fileName) ? 1 : 0}${fileName.split("/node_modules/").at(-1)}`;

  return `${file}\0${String(declaration.pos).padStart(10, "0")}`;
};

const buildNamedDocType = (options: BuildNamedDocTypeOptions): DocType => {
  const { context, type, depth, symbol, name } = options;

  return buildSemanticReference({
    context,
    symbol,
    name,
    typeArguments: getSemanticTypeArguments({
      context,
      type,
    }).map((typeArgument) => {
      return buildSemanticDocType({
        context,
        type: typeArgument,
        depth: depth + 1,
      });
    }),
  });
};

/**
 * A union or intersection the project named keeps its name instead of expanding, unless it is the
 * documented type itself.
 */
const isProjectAlias = (context: SemanticResolverContext, type: TypeScript.Type): boolean => {
  const declaration = type.aliasSymbol?.declarations?.[0];

  return (
    declaration !== undefined &&
    isProjectSemanticDeclaration(declaration) &&
    !context.targetDeclarations.has(declaration)
  );
};

const getFirstTypeArgument = (type: TypeScript.Type): TypeScript.Type | undefined => {
  return (type as TypeScript.TypeReference).typeArguments?.[0];
};

const isBooleanLiteralUnion = (ts: typeof TypeScript, type: TypeScript.Type): boolean => {
  return (
    type.isUnion() &&
    type.types.length === 2 &&
    type.types.every((member) => Boolean(member.flags & ts.TypeFlags.BooleanLiteral))
  );
};

const getSemanticTypeArguments = (
  options: GetSemanticTypeArgumentsOptions,
): readonly TypeScript.Type[] => {
  const { context, type } = options;

  if (type.aliasTypeArguments) {
    return type.aliasTypeArguments;
  }

  if (!(type.flags & context.ts.TypeFlags.Object)) {
    return [];
  }

  const objectType = type as TypeScript.ObjectType;

  if (!(objectType.objectFlags & context.ts.ObjectFlags.Reference)) {
    return [];
  }

  return context.checker.getTypeArguments(type as TypeScript.TypeReference);
};
