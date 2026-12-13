import type { DocSchema, DocgenProjectDiagnostic } from "@synthfall/typescript-docgen";

import { formatDocgenDiagnostic } from "@synthfall/typescript-docgen";
import MagicString from "magic-string";
import { parseSync } from "oxc-parser";

import type { GetDocsCall, GetDocsStaticTarget } from "../scanner";
import type {
  ImportedTypeStatus,
  SourcePosition,
  TransformCompiler,
  TransformEdit,
  TransformGetDocsOptions,
  TransformPlan,
  TransformResult,
} from "./transform.types";

import {
  findGetDocsOnlyImportRanges,
  findVirtualImportInsertionOffset,
  scanGetDocsModule,
} from "../scanner";
import { normalizePath } from "../utils";
import {
  createInlineSchemaReplacement,
  createVirtualBindingAllocator,
  createVirtualSchemaReplacement,
} from "./transform-writer";
import { ErrorMessages, FILE_START, WarningMessages } from "./transform.constants";

/**
 * A getDocs target resolved to a schema request, or the reason it cannot produce one together with
 * the files that can make it resolvable.
 */
type Target =
  | {
      sourceFile: string;
      typeName: string;
      deps: string[];
      label: string;
      unresolved?: never;
    }
  | {
      unresolved: string;
      deps: string[];
    };

type CompiledTarget = {
  schema: DocSchema;
  sourceFile: string;
  typeName: string;
};

type ApplyTransformPlanOptions = {
  code: string;
  id: string;
  plan: TransformPlan;
};

type ResolveTargetOptions<TCall> = {
  call: TCall;
  currentFile: string;
  compiler: TransformCompiler;
};

type ResolveExportedOptions = {
  compiler: TransformCompiler;
  specifier: string;
  importedName: string;
  fromFile: string;
  label: string;
  message: (status: ImportedTypeStatus) => string;
};

export const transformGetDocs = (input: TransformGetDocsOptions): TransformResult | null => {
  const { code, id } = input;

  const plan = planGetDocsTransform(input);

  if (!plan) {
    return null;
  }

  return applyTransformPlan({
    code,
    id,
    plan,
  });
};

/**
 * `codeStart` is where `code` begins in the module: a Vue script block starts inside its SFC.
 */
export const planGetDocsTransform = (
  input: TransformGetDocsOptions,
  codeStart: SourcePosition = FILE_START,
): TransformPlan | null => {
  const { code, id, lang, options } = input;

  if (!code.includes("getDocs")) {
    return null;
  }

  /*
   * Parser errors are not fatal here: oxc also reports recoverable type-level errors (for example
   * TS1354) for modules Vite compiles, and the recovered AST still drives correct edits.
   */
  const { program } = parseSync(id, code, {
    lang,
    sourceType: "module",
    preserveParens: false,
  });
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
  let isWatchUnchanged = false;
  const allocateVirtualBinding =
    options.allocateVirtualBinding ?? createVirtualBindingAllocator(code);

  const reportCall = (start: number, message: string): void => {
    const lines = code.slice(0, start).split(/\r\n|[\r\n\u2028\u2029]/u);
    const { length: lastLineLength } = lines[lines.length - 1];
    const line = codeStart.line + lines.length - 1;
    const column = (lines.length === 1 ? codeStart.column : 1) + lastLineLength;

    unresolved.push(`${id}:${line}:${column} ${message}`);
  };

  const compile = (target: Target): CompiledTarget | undefined => {
    deps.push(...target.deps);

    /* The type's key follows its declaring file; only the way there can move the target elsewhere. */
    for (const file of target.deps) {
      if (target.unresolved !== undefined || file !== target.sourceFile) {
        compiler.registerFileDependency(id, file);
      }
    }

    const fail = (message: string): undefined => {
      unresolved.push(message);
      isWatchUnchanged ||= target.deps.length > 0;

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

    compiler.registerConsumer({
      consumerModule: id,
      typeName,
      sourceFile,
    });
    diagnostics.push(...(result?.diagnostics ?? []).map(formatDocgenDiagnostic));

    if (!result?.schema) {
      return fail(WarningMessages.SCHEMA_UNRESOLVED(label, sourceFile));
    }

    deps.push(...new Set([...result.dependencies, sourceFile]));

    return {
      schema: result.schema,
      sourceFile,
      typeName,
    };
  };

  const schemaExpression = (compiled: CompiledTarget): string => {
    const { schema, sourceFile, typeName } = compiled;

    if (options.outputMode !== "virtual") {
      return createInlineSchemaReplacement(compiler.toClientSchema(schema));
    }

    const virtual = createVirtualSchemaReplacement(
      {
        sourceFile,
        typeName,
        configHash: compiler.getConfigHash(),
      },
      allocateVirtualBinding(),
    );

    virtualImports.push(virtual.importStatement);

    return virtual.replacement;
  };

  const replacementFor = (call: GetDocsCall): string | undefined => {
    if (call.kind === "generic") {
      const target = resolveGenericTarget({
        call,
        currentFile: id,
        compiler,
      });

      if (typeof target === "string") {
        reportCall(call.start, target);

        return undefined;
      }

      const compiled = compile(target);

      return compiled && schemaExpression(compiled);
    }

    if (!call.targets) {
      reportCall(call.start, WarningMessages.OPTIONS_UNSUPPORTED(call.unsupportedReason));

      return undefined;
    }

    const compiled = call.targets.map((target) => {
      return compile(
        resolveStaticTarget({
          call: target,
          currentFile: id,
          compiler,
        }),
      );
    });

    if (!compiled.every((item) => item !== undefined)) {
      return undefined;
    }

    if (!call.batch) {
      return schemaExpression(compiled[0]);
    }

    if (options.outputMode !== "virtual") {
      return createInlineSchemaReplacement(
        call.targets.map((target, index) => {
          return {
            ...target.metadata,
            docs: compiler.toClientSchema(compiled[index].schema),
          };
        }),
      );
    }

    const items = call.targets.map((target, index) => {
      return `{...${createInlineSchemaReplacement(target.metadata)},"docs":${schemaExpression(compiled[index])}}`;
    });

    return `[${items.join(",")}]`;
  };

  for (const call of [...scan.calls].reverse()) {
    const content = replacementFor(call);

    if (content !== undefined) {
      edits.push({
        start: call.start,
        end: call.end,
        content,
      });
      transformedCallStarts.add(call.start);
    }
  }

  const messages = [...new Set([...unresolved, ...diagnostics])];

  if (messages.length > 0) {
    if (options.failOnUnresolved) {
      throw new Error(ErrorMessages.COMPILE_FAILED(id, messages));
    }

    options.onUnresolved?.(messages);
  }

  if (edits.length === 0 && !isWatchUnchanged) {
    return null;
  }

  if (unresolved.length === 0) {
    const importRanges = findGetDocsOnlyImportRanges({
      scan,
      code,
      transformedCallStarts,
    });

    edits.push(
      ...importRanges.map((range) => {
        return {
          ...range,
          content: "",
        };
      }),
    );
  }

  if (virtualImports.length > 0) {
    const offset = findVirtualImportInsertionOffset(program, code);
    const separator = code[offset] === "\n" || code[offset] === "\r" ? "" : "\n";

    edits.push({
      start: offset,
      end: offset,
      content: `${virtualImports.join("\n")}${separator}`,
    });
  }

  return {
    edits,
    deps,
  };
};

export const applyTransformPlan = (options: ApplyTransformPlanOptions): TransformResult => {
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
    map: transformed.generateMap({
      source: id,
      includeContent: true,
      hires: "boundary",
    }),
    deps: plan.deps,
  };
};

/**
 * Returns the target of a generic call, or a message when the call itself is unsupported.
 */
const resolveGenericTarget = (
  options: ResolveTargetOptions<Extract<GetDocsCall, { kind: "generic" }>>,
): Target | string => {
  const { call, currentFile, compiler } = options;

  if (!call.typeArgText) {
    return WarningMessages.TYPE_ARGUMENT_MISSING;
  }

  if (!call.typeName) {
    return WarningMessages.TYPE_ARGUMENT_NOT_NAMED(call.typeArgText);
  }

  const label = WarningMessages.GENERIC_LABEL(call.typeName);

  if (call.hasNestedTypeBinding) {
    return WarningMessages.NESTED_TYPE(label);
  }

  if (!call.typeImport) {
    return {
      sourceFile: currentFile,
      typeName: call.typeName,
      deps: [],
      label,
    };
  }

  const { importSource, importedName } = call.typeImport;

  return resolveExported({
    compiler,
    specifier: importSource,
    importedName,
    fromFile: currentFile,
    label,
    message: (status) => {
      return WarningMessages.IMPORTED_TYPE_UNRESOLVED({
        label,
        importedName,
        importSource,
        status,
      });
    },
  });
};

const resolveStaticTarget = (options: ResolveTargetOptions<GetDocsStaticTarget>): Target => {
  const { call: target, currentFile, compiler } = options;

  const label = WarningMessages.STATIC_LABEL(target.path, target.symbol);

  return resolveExported({
    compiler,
    specifier: target.path,
    importedName: target.symbol,
    fromFile: currentFile,
    label,
    message: (status) => {
      if (status === "moduleUnresolved") {
        return WarningMessages.STATIC_MODULE_UNRESOLVED(label);
      }

      return WarningMessages.STATIC_SYMBOL_UNEXPORTED({
        label,
        path: target.path,
        symbol: target.symbol,
      });
    },
  });
};

const resolveExported = (options: ResolveExportedOptions): Target => {
  const { compiler, specifier, importedName, fromFile, label, message } = options;

  const resolved = compiler.resolveImportedType({
    specifier,
    importedName,
    fromFile,
  });

  if (resolved.status === "resolved") {
    return {
      sourceFile: resolved.filePath,
      typeName: resolved.typeName,
      deps: resolved.deps,
      label,
    };
  }

  return {
    unresolved: message(resolved.status),
    deps: resolved.deps,
  };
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

  return diagnostics.filter((diagnostic) => {
    return (
      diagnostic.code.startsWith("tsconfig-") ||
      (diagnostic.filePath !== undefined && targetFiles.has(normalizePath(diagnostic.filePath))) ||
      (diagnostic.importer !== undefined && targetFiles.has(normalizePath(diagnostic.importer)))
    );
  });
};
