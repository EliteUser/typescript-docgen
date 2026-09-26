import type { ParamPattern, TSType, TSTypeAnnotation } from "oxc-parser";

import type { DocFnParam, DocType } from "../schema/doc-schema";

type StaticFunctionParamContext = {
  buildType: (type: TSType) => DocType;
};
export const buildStaticFnParams = (
  params: ParamPattern[],
  context: StaticFunctionParamContext,
): DocFnParam[] => {
  return params.map((param) => buildStaticFnParam(param, context));
};
const buildStaticFnParam = (
  param: ParamPattern,
  context: StaticFunctionParamContext,
): DocFnParam => {
  if (param.type === "RestElement") {
    const name = param.argument.type === "Identifier" ? param.argument.name : "...";
    const type = buildParamType(param.typeAnnotation ?? param.argument.typeAnnotation, context);
    return { name, type, optional: false, rest: true };
  }
  if (param.type === "TSParameterProperty") {
    const inner = param.parameter;
    if (inner.type === "Identifier") {
      return {
        name: inner.name,
        type: buildParamType(inner.typeAnnotation, context),
        optional: inner.optional ?? false,
        rest: false,
      };
    }
    return unknownParam();
  }
  if (param.type === "Identifier") {
    return {
      name: param.name,
      type: buildParamType(param.typeAnnotation, context),
      optional: param.optional ?? false,
      rest: false,
    };
  }
  if (param.type === "AssignmentPattern") {
    const left = param.left;
    const name = left.type === "Identifier" ? left.name : "<param>";
    const type =
      left.type === "Identifier" && left.typeAnnotation
        ? buildParamType(left.typeAnnotation, context)
        : anyType();
    return { name, type, optional: true, rest: false };
  }
  return unknownParam();
};
const buildParamType = (
  annotation: TSTypeAnnotation | null | undefined,
  context: StaticFunctionParamContext,
): DocType => {
  return annotation?.typeAnnotation ? context.buildType(annotation.typeAnnotation) : anyType();
};
const unknownParam = (): DocFnParam => {
  return {
    name: "<param>",
    type: anyType(),
    optional: false,
    rest: false,
  };
};
const anyType = (): DocType => {
  return { kind: "intrinsic", name: "any" };
};
