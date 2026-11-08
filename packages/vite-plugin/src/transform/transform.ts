import type { DocSchema, DocgenProjectDiagnostic } from "@synthfall/oxc-ts-docgen";
import type { SourceMap } from "magic-string";

import { formatDocgenDiagnostic } from "@synthfall/oxc-ts-docgen";
import MagicString from "magic-string";
import { parseSync } from "oxc-parser";

import type { TypeRegistry } from "../registry/type-registry";
import type { GetDocsCall, GetDocsStaticTarget } from "../scanner/get-docs-call-scanner";

import {
  findGetDocsOnlyImportRanges,
  findVirtualImportInsertionOffset,
  scanGetDocsModule,
} from "../scanner/get-docs-call-scanner";
import { normalizePath } from "../utils/path-utils";
import {
  createInlineSchemaReplacement,
  createVirtualBindingAllocator,
  createVirtualSchemaReplacement,
} from "./transform-writer";

export type ScriptLang = "ts" | "tsx" | "js" | "jsx";
export type TransformResult = {
  code: string;
  map: SourceMap;
  deps: string[];
};
type TransformEdit = {
  start: number;
  end: number;
  content: string;
};
type TransformPlan = {
  edits: TransformEdit[];
  deps: string[];
};
export type TransformCompiler = Pick<
  TypeRegistry,
  | "resolveImportedType"
  | "getConfigHash"
  | "getDiagnostics"
  | "getSchemaBuildResult"
  | "registerConsumer"
  | "registerConsumerModule"
  | "registerFileDependency"
>;
export type TransformOptions = {
  compiler: TransformCompiler;
  failOnUnresolved?: boolean;
  onUnresolved?: (messages: string[]) => void;
  outputMode?: "inline" | "virtual";
  allocateVirtualBinding?: () => string;
};
export type TransformGetDocsOptions = {
  /**
   * Module source text to transform.
   */
  code: string;
  /**
   * Absolute or Vite-normalized module id for the source text.
   */
  id: string;
  /**
   * Explicit parser language for source slices such as Vue SFC script blocks; otherwise the parser
   * infers it from `id`.
   */
  lang?: ScriptLang;
  options: TransformOptions;
};
/**
 * A getDocs target resolved to a schema request, or the reason it cannot produce one together with
 * the files that can make it resolvable.
 */
type Target =
  | { sourceFile: string; typeName: string; deps: string[]; label: string; unresolved?: never }
  | { unresolved: string; deps: string[] };
type CompiledTarget = { schema: DocSchema; sourceFile: string; typeName: string };

export const transformGetDocs = (input: TransformGetDocsOptions): TransformResult | null => {
  const plan = planGetDocsTransform(input);
  return plan ? applyTransformPlan({ code: input.code, id: input.id, plan }) : null;
};

export const planGetDocsTransform = (input: TransformGetDocsOptions): TransformPlan | null => {
  const { code, id, lang, options } = input;
  if (!code.includes("getDocs")) {
    return null;
  }
  // Parser errors are not fatal here: oxc also reports recoverable type-level errors (for example
  // TS1354) for modules Vite compiles, and the recovered AST still drives correct edits.
  const { program } = parseSync(id, code, { lang, sourceType: "module", preserveParens: false });
  const scan = scanGetDocsModule(program, code);
  if (scan.calls.length === 0) {
    return null;
  }
  const { compiler } = options;
  compiler.registerConsumerModule(id);
  const deps: string[] = [];
  const virtualImports: string[] = [];
  const unresolved: string[] = [];
  const diagnostics: string[] = [];
  const edits: TransformEdit[] = [];
  const transformedCallStarts = new Set<number>();
  let watchUnchanged = false;
  const allocateVirtualBinding =
    options.allocateVirtualBinding ?? createVirtualBindingAllocator(code);

  const compile = (target: Target): CompiledTarget | undefined => {
    deps.push(...target.deps);
    // The type's key follows its declaring file; only the way there can move the target elsewhere.
    for (const file of target.deps) {
      if (target.unresolved !== undefined || file !== target.sourceFile) {
        compiler.registerFileDependency(id, file);
      }
    }
    const fail = (message: string): undefined => {
      unresolved.push(message);
      watchUnchanged ||= target.deps.length > 0;
      return undefined;
    };
    if (target.unresolved !== undefined) {
      diagnostics.push(
        ...findTargetDiagnostics(compiler.getDiagnostics(), [id, ...target.deps]).map(
          formatDocgenDiagnostic,
        ),
      );
      return fail(target.unresolved);
    }
    const { sourceFile, typeName, label } = target;
    const result = compiler.getSchemaBuildResult(typeName, sourceFile);
    compiler.registerConsumer({ consumerModule: id, typeName, sourceFile });
    diagnostics.push(...(result?.diagnostics ?? []).map(formatDocgenDiagnostic));
    if (!result?.schema) {
      return fail(`${label} could not be resolved from ${sourceFile}`);
    }
    deps.push(...new Set([...result.dependencies, sourceFile]));
    if (result.fallbackReason === "semanticFallbackUnavailable") {
      return fail(
        `${label} requires semantic fallback, but semantic fallback was unavailable for ${sourceFile}`,
      );
    }
    return { schema: result.schema, sourceFile, typeName };
  };

  const schemaExpression = ({ schema, sourceFile, typeName }: CompiledTarget): string => {
    if (options.outputMode !== "virtual") {
      return createInlineSchemaReplacement(schema);
    }
    const virtual = createVirtualSchemaReplacement(
      { sourceFile, typeName, configHash: compiler.getConfigHash() },
      allocateVirtualBinding(),
    );
    virtualImports.push(virtual.importStatement);
    return virtual.replacement;
  };

  const replacementFor = (call: GetDocsCall): string | undefined => {
    if (call.kind === "generic") {
      const target = resolveGenericTarget(call, id, compiler);
      if (typeof target === "string") {
        unresolved.push(target);
        return undefined;
      }
      const compiled = compile(target);
      return compiled && schemaExpression(compiled);
    }
    if (!call.targets) {
      unresolved.push(`getDocs options at ${call.start} ${call.unsupportedReason}.`);
      return undefined;
    }
    const compiled = call.targets.map((target) =>
      compile(resolveStaticTarget(target, id, compiler)),
    );
    if (!compiled.every((item) => item !== undefined)) {
      return undefined;
    }
    if (!call.batch) {
      return schemaExpression(compiled[0]);
    }
    if (options.outputMode !== "virtual") {
      return createInlineSchemaReplacement(
        call.targets.map((target, index) => ({ ...target.metadata, docs: compiled[index].schema })),
      );
    }
    const items = call.targets.map(
      (target, index) =>
        `{...${createInlineSchemaReplacement(target.metadata)},"docs":${schemaExpression(compiled[index])}}`,
    );
    return `[${items.join(",")}]`;
  };

  for (const call of [...scan.calls].reverse()) {
    const content = replacementFor(call);
    if (content !== undefined) {
      edits.push({ start: call.start, end: call.end, content });
      transformedCallStarts.add(call.start);
    }
  }

  const messages = [...new Set([...unresolved, ...diagnostics])];
  if (messages.length > 0) {
    if (options.failOnUnresolved) {
      throw new Error(
        [
          `@synthfall/oxc-ts-docgen-vite could not compile all getDocs() calls in ${id}.`,
          ...messages.map((message) => `- ${message}`),
        ].join("\n"),
      );
    }
    options.onUnresolved?.(messages);
  }
  if (edits.length === 0 && !watchUnchanged) {
    return null;
  }
  if (unresolved.length === 0) {
    const importRanges = findGetDocsOnlyImportRanges(scan, code, transformedCallStarts);
    edits.push(...importRanges.map((range) => ({ ...range, content: "" })));
  }
  if (virtualImports.length > 0) {
    const offset = findVirtualImportInsertionOffset(program, code);
    const separator = code[offset] === "\n" || code[offset] === "\r" ? "" : "\n";
    edits.push({ start: offset, end: offset, content: `${virtualImports.join("\n")}${separator}` });
  }
  return { edits, deps };
};

export const applyTransformPlan = (options: {
  code: string;
  id: string;
  plan: TransformPlan;
}): TransformResult => {
  const { code, id, plan } = options;
  const transformed = new MagicString(code);
  for (const edit of plan.edits) {
    if (edit.start === edit.end) {
      transformed.appendLeft(edit.start, edit.content);
    } else {
      transformed.overwrite(edit.start, edit.end, edit.content);
    }
  }
  return {
    code: transformed.toString(),
    map: transformed.generateMap({ source: id, includeContent: true, hires: "boundary" }),
    deps: plan.deps,
  };
};

/**
 * Returns the target of a generic call, or a message when the call itself is unsupported.
 */
const resolveGenericTarget = (
  call: Extract<GetDocsCall, { kind: "generic" }>,
  currentFile: string,
  compiler: TransformCompiler,
): Target | string => {
  if (!call.typeArgText) {
    return `getDocs call at ${call.start} is missing a type argument`;
  }
  if (!call.typeName) {
    return [
      `getDocs<${call.typeArgText}> at ${call.start} must use a plain named type reference.`,
      "Name the type first, then call getDocs<Name>().",
    ].join(" ");
  }
  const label = `getDocs<${call.typeName}>`;
  if (call.hasNestedTypeBinding) {
    return `${label} at ${call.start} refers to a nested type declaration`;
  }
  if (!call.typeImport) {
    return { sourceFile: currentFile, typeName: call.typeName, deps: [], label };
  }
  const { importSource, importedName } = call.typeImport;
  return resolveExported(compiler, importSource, importedName, currentFile, label, (status) =>
    [
      `${label} imports ${importedName} from ${JSON.stringify(importSource)}, but the target module`,
      status === "moduleUnresolved" ? "could not be resolved" : "does not export that type",
    ].join(" "),
  );
};

const resolveStaticTarget = (
  target: GetDocsStaticTarget,
  currentFile: string,
  compiler: TransformCompiler,
): Target => {
  const label = `getDocs({ path: ${JSON.stringify(target.path)}, symbol: ${JSON.stringify(target.symbol)} })`;
  return resolveExported(compiler, target.path, target.symbol, currentFile, label, (status) =>
    status === "moduleUnresolved"
      ? `${label} could not resolve the target module`
      : `${label} resolved ${JSON.stringify(target.path)}, but ${target.symbol} is not exported by the target module`,
  );
};

const resolveExported = (
  compiler: TransformCompiler,
  specifier: string,
  importedName: string,
  fromFile: string,
  label: string,
  message: (status: "moduleUnresolved" | "symbolUnexported") => string,
): Target => {
  const resolved = compiler.resolveImportedType({
    specifier,
    importedName,
    fromFile,
  });
  return resolved.status === "resolved"
    ? { sourceFile: resolved.filePath, typeName: resolved.typeName, deps: resolved.deps, label }
    : { unresolved: message(resolved.status), deps: resolved.deps };
};

/**
 * An unresolved target has no build result, so report the project setup diagnostics and those
 * concerning the files the failed target resolution touched.
 */
const findTargetDiagnostics = (
  diagnostics: DocgenProjectDiagnostic[],
  files: string[],
): DocgenProjectDiagnostic[] => {
  const targetFiles = new Set(files.map(normalizePath));
  return diagnostics.filter(
    (diagnostic) =>
      diagnostic.code.startsWith("tsconfig-") ||
      diagnostic.code === "resolver-setup-failed" ||
      (diagnostic.filePath !== undefined && targetFiles.has(normalizePath(diagnostic.filePath))) ||
      (diagnostic.importer !== undefined && targetFiles.has(normalizePath(diagnostic.importer))),
  );
};
