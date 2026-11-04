import type {
  Argument,
  BindingIdentifier,
  ArrayExpression,
  Expression,
  ObjectExpression,
  ObjectProperty,
  Program,
  TSType,
} from "oxc-parser";
import type { ScopeTrackerImport, ScopeTrackerNode } from "oxc-walker";

import { ScopeTracker, walk } from "oxc-walker";
export type GetDocsJsonValue = string | number | boolean | null;
export type GetDocsStaticTarget = {
  path: string;
  symbol: string;
  metadata: Record<string, GetDocsJsonValue>;
};
export type GetDocsGenericCall = {
  start: number;
  end: number;
  kind: "generic";
  typeArgText: string | undefined;
  typeArg: TSType | undefined;
  typeArgCount: number;
  hasNestedTypeBinding: boolean;
};
export type GetDocsObjectCall = {
  start: number;
  end: number;
  kind: "object";
  target: GetDocsStaticTarget | undefined;
  unsupportedReason: string | undefined;
};
export type GetDocsBatchCall = {
  start: number;
  end: number;
  kind: "batch";
  targets: GetDocsStaticTarget[] | undefined;
  unsupportedReason: string | undefined;
};
export type GetDocsCall = GetDocsGenericCall | GetDocsObjectCall | GetDocsBatchCall;
export type GetDocsTypeImport = { importSource: string; importedName: string };
export type GetDocsImportUsage = {
  start: number;
  end: number;
  onlyGetDocs: boolean;
  callStarts: Set<number>;
  hasOtherUses: boolean;
};
export type GetDocsScanResult = {
  calls: GetDocsCall[];
  typeImports: Map<string, GetDocsTypeImport>;
  getDocsImports: GetDocsImportUsage[];
};
type ExpandImportRangeOptions = {
  code: string;
  start: number;
  end: number;
};
type StaticConstExpression = {
  expression: Expression;
  idStart: number;
  idEnd: number;
};
type StaticOptionsResult =
  | {
      kind: "object";
      target: GetDocsStaticTarget | undefined;
      unsupportedReason: string | undefined;
    }
  | {
      kind: "batch";
      targets: GetDocsStaticTarget[] | undefined;
      unsupportedReason: string | undefined;
    };
const DOCGEN_IMPORT_SOURCE = "@synthfall/oxc-ts-docgen";
export const findGetDocsOnlyImportRanges = (
  scan: GetDocsScanResult,
  code: string,
  transformedCallStarts: ReadonlySet<number>,
): Array<{
  start: number;
  end: number;
}> => {
  return scan.getDocsImports
    .filter(
      (usage) =>
        usage.onlyGetDocs &&
        !usage.hasOtherUses &&
        [...usage.callStarts].every((start) => transformedCallStarts.has(start)),
    )
    .map(({ start, end }) => expandImportRange({ code, start, end }));
};
export const findVirtualImportInsertionOffset = (program: Program, code: string): number => {
  return findDirectivePrologueEnd(code, program);
};
export const scanGetDocsModule = (program: Program, source: string): GetDocsScanResult => {
  const calls: GetDocsCall[] = [];
  const typeImports = new Map<string, GetDocsTypeImport>();
  const getDocsImports: GetDocsImportUsage[] = [];
  const usageByStart = new Map<number, GetDocsImportUsage>();
  const constExpressions = new Map<string, StaticConstExpression>();
  for (const stmt of program.body) {
    if (stmt.type === "VariableDeclaration" && stmt.kind === "const") {
      for (const declaration of stmt.declarations) {
        if (declaration.id.type === "Identifier" && declaration.init) {
          constExpressions.set(declaration.id.name, {
            expression: declaration.init,
            idStart: declaration.id.start,
            idEnd: declaration.id.end,
          });
        }
      }
    }
    if (stmt.type !== "ImportDeclaration") continue;
    for (const spec of stmt.specifiers ?? []) {
      if (spec.type === "ImportSpecifier" || spec.type === "ImportDefaultSpecifier") {
        const localName = spec.local.name;
        if (!typeImports.has(localName)) {
          typeImports.set(localName, {
            importSource: stmt.source.value,
            importedName:
              spec.type === "ImportDefaultSpecifier"
                ? "default"
                : spec.imported.type === "Identifier"
                  ? spec.imported.name
                  : localName,
          });
        }
      }
    }
    if (!isDocgenImportSource(stmt.source.value)) continue;
    const specifiers = stmt.specifiers ?? [];
    const usage: GetDocsImportUsage = {
      start: stmt.start,
      end: stmt.end,
      onlyGetDocs:
        specifiers.length > 0 &&
        specifiers.every(
          (spec) =>
            spec.type === "ImportSpecifier" &&
            spec.imported.type === "Identifier" &&
            spec.imported.name === "getDocs",
        ),
      callStarts: new Set(),
      hasOtherUses: false,
    };
    getDocsImports.push(usage);
    usageByStart.set(stmt.start, usage);
  }
  const scopeTracker = new ScopeTracker({ preserveExitedScopes: true });
  walk(program, {
    scopeTracker,
    enter() {},
  });
  scopeTracker.freeze();
  walk(program, {
    scopeTracker,
    enter(node, parent) {
      if (node.type === "Identifier" && parent?.type !== "ImportSpecifier") {
        const declaration = scopeTracker.getDeclaration(node.name);
        if (isDocgenGetDocsImport(declaration)) {
          const usage = usageByStart.get(declaration.importNode.start);
          if (usage) {
            if (parent?.type === "CallExpression" && parent.callee === node) {
              usage.callStarts.add(parent.start);
            } else {
              usage.hasOtherUses = true;
            }
          }
        }
      }
      if (node.type !== "CallExpression") {
        return;
      }
      const callee = node.callee;
      if (callee.type !== "Identifier") {
        return;
      }
      const declaration = scopeTracker.getDeclaration(callee.name);
      if (!isDocgenGetDocsImport(declaration)) {
        return;
      }
      const args = node.arguments;
      const argument = args[0];
      const hasRuntimeOptions = args.length > 0;
      const typeParams = node.typeArguments;
      let typeArgText: string | undefined;
      let typeArg: TSType | undefined;
      const typeArgCount = typeParams?.params.length ?? 0;
      if (typeParams && typeParams.params.length > 0) {
        const firstParam = typeParams.params[0];
        typeArg = firstParam;
        typeArgText = source.slice(firstParam.start, firstParam.end);
      }
      if (hasRuntimeOptions) {
        const optionsResult =
          args.length !== 1
            ? {
                kind: "object" as const,
                target: undefined,
                unsupportedReason: "must pass exactly one static object or array argument",
              }
            : typeArgCount > 0
              ? {
                  kind: "object" as const,
                  target: undefined,
                  unsupportedReason: "must use either a type argument or static options, not both",
                }
              : evaluateGetDocsOptions({
                  argument,
                  resolveIdentifier: (identifier) =>
                    resolveTopLevelConstIdentifier({
                      identifier,
                      constExpressions,
                      declaration: scopeTracker.getDeclaration(identifier.name),
                    }),
                });
        calls.push({
          start: node.start,
          end: node.end,
          ...optionsResult,
        });
        return;
      }
      const typeName =
        typeArg?.type === "TSTypeReference" &&
        !typeArg.typeArguments?.params.length &&
        typeArg.typeName.type === "Identifier"
          ? typeArg.typeName.name
          : undefined;
      const typeDeclaration = typeName
        ? scopeTracker.getDeclaration(typeName, { mode: "type" })
        : null;
      calls.push({
        start: node.start,
        end: node.end,
        kind: "generic",
        typeArgText,
        typeArg,
        typeArgCount,
        hasNestedTypeBinding: typeDeclaration !== null && typeDeclaration.scope !== "",
      });
    },
  });
  return { calls, typeImports, getDocsImports };
};
const evaluateGetDocsOptions = (options: {
  argument: Argument | undefined;
  resolveIdentifier: (identifier: BindingIdentifier) => Expression | undefined;
}): StaticOptionsResult => {
  const { argument, resolveIdentifier } = options;
  if (!argument || argument.type === "SpreadElement") {
    return {
      kind: "object",
      target: undefined,
      unsupportedReason: "must pass one static object or array argument",
    };
  }
  const expression = resolveStaticExpression({
    expression: argument,
    resolveIdentifier,
    seenIdentifiers: new Set(),
  });
  if (expression.type === "ObjectExpression") {
    return {
      kind: "object",
      ...evaluateStaticTarget(expression),
    };
  }
  if (expression.type === "ArrayExpression") {
    return {
      kind: "batch",
      ...evaluateStaticTargetList(expression),
    };
  }
  return {
    kind: "object",
    target: undefined,
    unsupportedReason: "must pass a static object or array argument",
  };
};
const evaluateStaticTargetList = (
  expression: ArrayExpression,
): {
  targets: GetDocsStaticTarget[] | undefined;
  unsupportedReason: string | undefined;
} => {
  const targets: GetDocsStaticTarget[] = [];
  for (const element of expression.elements) {
    if (!element || element.type === "SpreadElement") {
      return {
        targets: undefined,
        unsupportedReason: "batch targets must be static object literals without spreads",
      };
    }
    const resolvedElement = unwrapExpression(element);
    if (resolvedElement.type !== "ObjectExpression") {
      return {
        targets: undefined,
        unsupportedReason: "batch targets must be static object literals",
      };
    }
    const targetResult = evaluateStaticTarget(resolvedElement);
    if (!targetResult.target) {
      return {
        targets: undefined,
        unsupportedReason: targetResult.unsupportedReason,
      };
    }
    targets.push(targetResult.target);
  }
  return { targets, unsupportedReason: undefined };
};
const evaluateStaticTarget = (
  expression: ObjectExpression,
): {
  target: GetDocsStaticTarget | undefined;
  unsupportedReason: string | undefined;
} => {
  const values: Record<string, GetDocsJsonValue> = Object.create(null);
  for (const property of expression.properties) {
    if (property.type === "SpreadElement") {
      return {
        target: undefined,
        unsupportedReason: "target objects must not use spreads",
      };
    }
    if (property.kind !== "init" || property.method || property.computed) {
      return {
        target: undefined,
        unsupportedReason: "target objects must use static data properties",
      };
    }
    const key = getStaticPropertyKey(property.key);
    if (key === undefined) {
      return {
        target: undefined,
        unsupportedReason: "target objects must use static string property names",
      };
    }
    const value = evaluateJsonValue(property.value);
    if (value === undefined) {
      return {
        target: undefined,
        unsupportedReason: "target object values must be static JSON primitives",
      };
    }
    values[key] = value;
  }
  const path = values.path;
  const symbol = values.symbol;
  if (typeof path !== "string" || typeof symbol !== "string") {
    return {
      target: undefined,
      unsupportedReason: "target objects must include string path and symbol properties",
    };
  }
  const { path: _path, symbol: _symbol, ...metadata } = values;
  return {
    target: { path, symbol, metadata },
    unsupportedReason: undefined,
  };
};
const evaluateJsonValue = (value: Expression): GetDocsJsonValue | undefined => {
  const literal = unwrapExpression(value);
  if (literal.type === "Literal") {
    if (
      typeof literal.value === "string" ||
      typeof literal.value === "number" ||
      typeof literal.value === "boolean" ||
      literal.value === null
    ) {
      return literal.value;
    }
  }
  return undefined;
};
const resolveStaticExpression = (options: {
  expression: Expression;
  resolveIdentifier: (identifier: BindingIdentifier) => Expression | undefined;
  seenIdentifiers: Set<string>;
}): Expression => {
  const { expression, resolveIdentifier, seenIdentifiers } = options;
  const unwrapped = unwrapExpression(expression);
  if (unwrapped.type !== "Identifier") {
    return unwrapped;
  }
  if (seenIdentifiers.has(unwrapped.name)) {
    return unwrapped;
  }
  const init = resolveIdentifier(unwrapped);
  if (!init) {
    return unwrapped;
  }
  seenIdentifiers.add(unwrapped.name);
  return resolveStaticExpression({
    expression: init,
    resolveIdentifier,
    seenIdentifiers,
  });
};
const resolveTopLevelConstIdentifier = (options: {
  identifier: BindingIdentifier;
  constExpressions: Map<string, StaticConstExpression>;
  declaration: ScopeTrackerNode | null;
}): Expression | undefined => {
  const { identifier, constExpressions, declaration } = options;
  const staticConst = constExpressions.get(identifier.name);
  if (!staticConst || declaration?.type !== "Variable" || declaration.scope !== "") {
    return undefined;
  }
  if (
    declaration.node.start !== staticConst.idStart ||
    declaration.node.end !== staticConst.idEnd
  ) {
    return undefined;
  }
  return staticConst.expression;
};
const unwrapExpression = (expression: Expression): Expression => {
  let current = expression;
  while (
    current.type === "TSAsExpression" ||
    current.type === "TSSatisfiesExpression" ||
    current.type === "TSTypeAssertion" ||
    current.type === "TSNonNullExpression" ||
    current.type === "ParenthesizedExpression"
  ) {
    current = current.expression;
  }
  return current;
};
const getStaticPropertyKey = (key: ObjectProperty["key"]): string | undefined => {
  if (key.type === "Identifier") {
    return key.name;
  }
  if (key.type === "Literal") {
    if (typeof key.value === "string" || typeof key.value === "number") {
      return String(key.value);
    }
  }
  return undefined;
};
const expandImportRange = (
  options: ExpandImportRangeOptions,
): {
  start: number;
  end: number;
} => {
  const { code, start, end } = options;
  let expandedEnd = end;
  if (code[expandedEnd] === ";") expandedEnd++;
  if (code.slice(expandedEnd, expandedEnd + 2) === "\r\n") {
    expandedEnd += 2;
  } else if (code[expandedEnd] === "\n") {
    expandedEnd++;
  }
  return { start, end: expandedEnd };
};
const findDirectivePrologueEnd = (code: string, program: Program): number => {
  let offset = 0;
  for (const stmt of program.body) {
    if (stmt.type !== "ExpressionStatement") {
      break;
    }
    const expression = stmt.expression;
    if (expression.type !== "Literal") {
      break;
    }
    if (typeof expression.value !== "string") {
      break;
    }
    offset = includeLineBreak(code, stmt.end);
  }
  return offset;
};
const includeLineBreak = (code: string, lineEnd: number): number => {
  return code[lineEnd] === "\n" ? lineEnd + 1 : lineEnd;
};
const isDocgenGetDocsImport = (
  declaration: ReturnType<ScopeTracker["getDeclaration"]>,
): declaration is ScopeTrackerImport => {
  if (declaration?.type !== "Import") {
    return false;
  }
  if (!isDocgenImportSource(declaration.importNode.source.value)) {
    return false;
  }
  const spec = declaration.node;
  return (
    spec.type === "ImportSpecifier" &&
    spec.imported.type === "Identifier" &&
    spec.imported.name === "getDocs"
  );
};
const isDocgenImportSource = (source: string): boolean => {
  return source === DOCGEN_IMPORT_SOURCE;
};
