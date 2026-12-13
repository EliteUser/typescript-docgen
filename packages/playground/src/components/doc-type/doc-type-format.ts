import type { DocFnParam, DocProperty, DocType } from "@synthfall/typescript-docgen";

const MAX_DEPTH = 3;
const MAX_OBJECT_PROPERTIES = 4;

export const formatDocType = (type: DocType, depth = 0): string => {
  if (depth > MAX_DEPTH) {
    return "...";
  }

  const next = depth + 1;

  switch (type.kind) {
    case "primitive":
    case "intrinsic":
      return type.name;
    case "literal":
      return type.value;
    case "reference":
      return formatReference(type, next);
    case "union":
      return type.members.map((member) => formatDocType(member, next)).join(" | ");
    case "intersection":
      return type.members.map((member) => formatDocType(member, next)).join(" & ");
    case "array": {
      const element = formatDocType(type.elementType, next);

      return needsArrayWrapper(type.elementType) ? `Array<${element}>` : `${element}[]`;
    }
    case "tuple":
      return `[${type.elements.map((element) => formatDocType(element, next)).join(", ")}]`;
    case "object":
      return formatObject(type.properties, next);
    case "function":
      return `${formatFunctionParams(type.parameters, next)} => ${formatDocType(type.returnType, next)}`;
    case "mapped":
      return `{ [${type.parameter} in ${formatDocType(type.constraint, next)}]: ${formatDocType(type.type, next)} }`;
    case "conditional":
      return `${formatDocType(type.checkType, next)} extends ${formatDocType(type.extendsType, next)} ? ${formatDocType(type.trueType, next)} : ${formatDocType(type.falseType, next)}`;
    case "indexedAccess":
      return `${formatDocType(type.objectType, next)}[${formatDocType(type.indexType, next)}]`;
    case "templateLiteral":
      return `\`${type.spans
        .map((span) => {
          return "text" in span ? span.text : "${...}";
        })
        .join("")}\``;
    case "keyof":
      return `keyof ${formatDocType(type.type, next)}`;
    case "typeof":
      return `typeof ${type.name}`;
    case "infer":
      return `infer ${type.name}`;
    case "rest":
      return `...${formatDocType(type.type, next)}`;
    case "unresolved":
      return type.text || "unknown";
  }
};

const formatReference = (type: Extract<DocType, { kind: "reference" }>, depth: number): string => {
  return type.typeArguments?.length
    ? `${type.name}<${type.typeArguments.map((arg) => formatDocType(arg, depth)).join(", ")}>`
    : type.name;
};

const formatObject = (properties: DocProperty[], depth: number): string => {
  if (properties.length === 0) {
    return "{}";
  }

  const parts = properties.slice(0, MAX_OBJECT_PROPERTIES).map((prop) => {
    const readonly = prop.readonly ? "readonly " : "";
    const optional = prop.optional ? "?" : "";

    return `${readonly}${prop.name}${optional}: ${formatDocType(prop.type, depth)}`;
  });

  if (properties.length > MAX_OBJECT_PROPERTIES) {
    parts.push("...");
  }

  return `{ ${parts.join("; ")} }`;
};

const formatFunctionParams = (params: DocFnParam[], depth: number): string => {
  return `(${params
    .map((param) => {
      const rest = param.rest ? "..." : "";
      const optional = param.optional ? "?" : "";

      return `${rest}${param.name}${optional}: ${formatDocType(param.type, depth)}`;
    })
    .join(", ")})`;
};

export const needsArrayWrapper = (type: DocType): boolean => {
  return type.kind === "union" || type.kind === "intersection" || type.kind === "function";
};
