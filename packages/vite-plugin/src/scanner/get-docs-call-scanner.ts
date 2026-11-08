import type { Argument, ArrayExpression, Expression, ObjectExpression, Program } from "oxc-parser";
import type { ScopeTrackerImport, ScopeTrackerNode } from "oxc-walker";

import { ScopeTracker, walk } from "oxc-walker";

type GetDocsJsonValue = string | number | boolean | null;
export type GetDocsStaticTarget = {
  path: string;
  symbol: string;
  metadata: Record<string, GetDocsJsonValue>;
};
export type GetDocsTypeImport = { importSource: string; importedName: string };
type GetDocsGenericCall = {
  kind: "generic";
  start: number;
  end: number;
  /**
   * Source text of the first type argument.
   */
  typeArgText: string | undefined;
  /**
   * Name of a single plain type reference argument.
   */
  typeName: string | undefined;
  /**
   * Module import that declares `typeName`, when it is imported.
   */
  typeImport: GetDocsTypeImport | undefined;
  hasNestedTypeBinding: boolean;
};
type StaticTargets =
  | { targets: GetDocsStaticTarget[]; unsupportedReason?: undefined }
  | { targets?: undefined; unsupportedReason: string };
type StaticOptions = StaticTargets & {
  /**
   * Whether the call passes a target array and returns an array of target metadata and docs.
   */
  batch: boolean;
};
type GetDocsStaticCall = StaticOptions & { kind: "static"; start: number; end: number };
export type GetDocsCall = GetDocsGenericCall | GetDocsStaticCall;
type GetDocsImportUsage = {
  start: number;
  end: number;
  onlyGetDocs: boolean;
  callStarts: Set<number>;
  hasOtherUses: boolean;
};
type GetDocsScanResult = {
  calls: GetDocsCall[];
  getDocsImports: GetDocsImportUsage[];
};

const DOCGEN_IMPORT_SOURCE = "@synthfall/oxc-ts-docgen";

export const findGetDocsOnlyImportRanges = (
  scan: GetDocsScanResult,
  code: string,
  transformedCallStarts: ReadonlySet<number>,
): Array<{ start: number; end: number }> =>
  scan.getDocsImports
    .filter(
      (usage) =>
        usage.onlyGetDocs &&
        !usage.hasOtherUses &&
        [...usage.callStarts].every((start) => transformedCallStarts.has(start)),
    )
    .map(({ start, end }) => {
      let expandedEnd = code[end] === ";" ? end + 1 : end;
      if (code.startsWith("\r\n", expandedEnd)) {
        expandedEnd += 2;
      } else if (code[expandedEnd] === "\n") {
        expandedEnd++;
      }
      return { start, end: expandedEnd };
    });

/**
 * Offset after the directive prologue, where generated imports may be inserted.
 */
export const findVirtualImportInsertionOffset = (program: Program, code: string): number => {
  let offset = 0;
  for (const stmt of program.body) {
    if (
      stmt.type !== "ExpressionStatement" ||
      stmt.expression.type !== "Literal" ||
      typeof stmt.expression.value !== "string"
    ) {
      break;
    }
    offset = code[stmt.end] === "\n" ? stmt.end + 1 : stmt.end;
  }
  return offset;
};

export const scanGetDocsModule = (program: Program, source: string): GetDocsScanResult => {
  const calls: GetDocsCall[] = [];
  const getDocsImports: GetDocsImportUsage[] = [];
  const usageByStart = new Map<number, GetDocsImportUsage>();
  for (const stmt of program.body) {
    if (stmt.type !== "ImportDeclaration" || stmt.source.value !== DOCGEN_IMPORT_SOURCE) {
      continue;
    }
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
  walk(program, { scopeTracker, enter() {} });
  scopeTracker.freeze();
  walk(program, {
    scopeTracker,
    enter(node, parent) {
      if (node.type === "Identifier" && parent?.type !== "ImportSpecifier") {
        const declaration = scopeTracker.getDeclaration(node.name);
        if (isDocgenGetDocsImport(declaration)) {
          const usage = usageByStart.get(declaration.importNode.start);
          if (usage && parent?.type === "CallExpression" && parent.callee === node) {
            usage.callStarts.add(parent.start);
          } else if (usage) {
            usage.hasOtherUses = true;
          }
        }
      }
      if (
        node.type !== "CallExpression" ||
        node.callee.type !== "Identifier" ||
        !isDocgenGetDocsImport(scopeTracker.getDeclaration(node.callee.name))
      ) {
        return;
      }
      const { start, end } = node;
      const args = node.arguments;
      const typeParams = node.typeArguments?.params ?? [];
      if (args.length > 0) {
        const targets: StaticOptions =
          args.length !== 1
            ? {
                batch: false,
                unsupportedReason: "must pass exactly one static object or array argument",
              }
            : typeParams.length > 0
              ? {
                  batch: false,
                  unsupportedReason: "must use either a type argument or static options, not both",
                }
              : evaluateGetDocsOptions(args[0], (name) =>
                  resolveTopLevelConst(scopeTracker.getDeclaration(name)),
                );
        calls.push({ kind: "static", start, end, ...targets });
        return;
      }
      const typeArg = typeParams[0];
      const typeName =
        typeParams.length === 1 &&
        typeArg.type === "TSTypeReference" &&
        !typeArg.typeArguments?.params.length &&
        typeArg.typeName.type === "Identifier"
          ? typeArg.typeName.name
          : undefined;
      const typeDeclaration = typeName
        ? scopeTracker.getDeclaration(typeName, { mode: "type" })
        : null;
      calls.push({
        kind: "generic",
        start,
        end,
        typeArgText: typeArg ? source.slice(typeArg.start, typeArg.end) : undefined,
        typeName,
        typeImport: typeDeclaration?.type === "Import" ? toTypeImport(typeDeclaration) : undefined,
        hasNestedTypeBinding: typeDeclaration !== null && typeDeclaration.scope !== "",
      });
    },
  });
  return { calls, getDocsImports };
};

const toTypeImport = (declaration: ScopeTrackerImport): GetDocsTypeImport | undefined => {
  const spec = declaration.node;
  if (spec.type === "ImportDefaultSpecifier") {
    return { importSource: declaration.importNode.source.value, importedName: "default" };
  }
  if (spec.type === "ImportSpecifier") {
    return {
      importSource: declaration.importNode.source.value,
      importedName: spec.imported.type === "Identifier" ? spec.imported.name : spec.local.name,
    };
  }
  return undefined;
};

const evaluateGetDocsOptions = (
  argument: Argument,
  resolveIdentifier: (name: string) => Expression | undefined,
): StaticOptions => {
  if (argument.type === "SpreadElement") {
    return { batch: false, unsupportedReason: "must pass one static object or array argument" };
  }
  let expression = unwrapExpression(argument);
  const seen = new Set<string>();
  while (expression.type === "Identifier" && !seen.has(expression.name)) {
    seen.add(expression.name);
    const init = resolveIdentifier(expression.name);
    if (!init) {
      break;
    }
    expression = unwrapExpression(init);
  }
  if (expression.type === "ObjectExpression") {
    const target = evaluateStaticTarget(expression);
    return typeof target === "string"
      ? { batch: false, unsupportedReason: target }
      : { batch: false, targets: [target] };
  }
  if (expression.type === "ArrayExpression") {
    return { batch: true, ...evaluateStaticTargetList(expression) };
  }
  return { batch: false, unsupportedReason: "must pass a static object or array argument" };
};

const evaluateStaticTargetList = (expression: ArrayExpression): StaticTargets => {
  const targets: GetDocsStaticTarget[] = [];
  for (const element of expression.elements) {
    if (!element || element.type === "SpreadElement") {
      return { unsupportedReason: "batch targets must be static object literals without spreads" };
    }
    const resolvedElement = unwrapExpression(element);
    if (resolvedElement.type !== "ObjectExpression") {
      return { unsupportedReason: "batch targets must be static object literals" };
    }
    const target = evaluateStaticTarget(resolvedElement);
    if (typeof target === "string") {
      return { unsupportedReason: target };
    }
    targets.push(target);
  }
  return { targets };
};

/**
 * Returns the static target, or the reason the object literal is not one.
 */
const evaluateStaticTarget = (expression: ObjectExpression): GetDocsStaticTarget | string => {
  const values: Record<string, GetDocsJsonValue> = Object.create(null);
  for (const property of expression.properties) {
    if (property.type === "SpreadElement") {
      return "target objects must not use spreads";
    }
    if (property.kind !== "init" || property.method || property.computed) {
      return "target objects must use static data properties";
    }
    const key =
      property.key.type === "Identifier"
        ? property.key.name
        : property.key.type === "Literal" &&
            (typeof property.key.value === "string" || typeof property.key.value === "number")
          ? String(property.key.value)
          : undefined;
    if (key === undefined) {
      return "target objects must use static string property names";
    }
    const value = unwrapExpression(property.value);
    if (
      value.type !== "Literal" ||
      !(
        typeof value.value === "string" ||
        typeof value.value === "number" ||
        typeof value.value === "boolean" ||
        value.value === null
      )
    ) {
      return "target object values must be static JSON primitives";
    }
    values[key] = value.value;
  }
  const { path, symbol, ...metadata } = values;
  if (typeof path !== "string" || typeof symbol !== "string") {
    return "target objects must include string path and symbol properties";
  }
  return { path, symbol, metadata };
};

/**
 * Initializer of a top-level `const` binding; other bindings are runtime values.
 */
const resolveTopLevelConst = (declaration: ScopeTrackerNode | null): Expression | undefined => {
  if (
    declaration?.type !== "Variable" ||
    declaration.scope !== "" ||
    declaration.variableNode.kind !== "const"
  ) {
    return undefined;
  }
  return (
    declaration.variableNode.declarations.find(
      (declarator) =>
        declarator.id.type === "Identifier" && declarator.id.start === declaration.node.start,
    )?.init ?? undefined
  );
};

const unwrapExpression = (expression: Expression): Expression => {
  let current = expression;
  while (
    current.type === "TSAsExpression" ||
    current.type === "TSSatisfiesExpression" ||
    current.type === "TSTypeAssertion" ||
    current.type === "TSNonNullExpression"
  ) {
    current = current.expression;
  }
  return current;
};

const isDocgenGetDocsImport = (
  declaration: ScopeTrackerNode | null,
): declaration is ScopeTrackerImport =>
  declaration?.type === "Import" &&
  declaration.importNode.source.value === DOCGEN_IMPORT_SOURCE &&
  declaration.node.type === "ImportSpecifier" &&
  declaration.node.imported.type === "Identifier" &&
  declaration.node.imported.name === "getDocs";
