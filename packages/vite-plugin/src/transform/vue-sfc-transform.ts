import type { SFCScriptBlock } from "@vue/compiler-sfc";

import { parse } from "@vue/compiler-sfc";

import type {
  ScriptLang,
  TransformEdit,
  TransformGetDocsOptions,
  TransformResult,
} from "./transform.types";

import { applyTransformPlan, planGetDocsTransform } from "./transform";
import { createVirtualBindingAllocator } from "./transform-writer";

/**
 * Plans every inline script block of an SFC against one source-wide virtual binding allocator.
 */
export const transformVueSfcGetDocs = (
  input: Omit<TransformGetDocsOptions, "lang">,
): TransformResult | null => {
  const { code, id, options } = input;

  const { descriptor, errors } = parse(code, {
    filename: id,
    sourceMap: false,
  });

  if (errors.length > 0) {
    return null;
  }

  const blocks = [descriptor.script, descriptor.scriptSetup]
    .filter((block): block is SFCScriptBlock => {
      return block !== null && !block.src;
    })
    .sort((a, b) => a.loc.start.offset - b.loc.start.offset);
  const deps: string[] = [];
  const edits: TransformEdit[] = [];
  const allocateVirtualBinding = createVirtualBindingAllocator(code);
  let hasPlan = false;

  for (const block of blocks) {
    const lang = getScriptLang(block);
    const plan =
      lang &&
      planGetDocsTransform(
        {
          code: block.content,
          id,
          lang,
          options: {
            ...options,
            allocateVirtualBinding,
          },
        },
        block.loc.start,
      );

    if (!plan) {
      continue;
    }

    hasPlan = true;
    deps.push(...plan.deps);
    const offset = block.loc.start.offset;
    edits.push(
      ...plan.edits.map((edit) => {
        return {
          start: offset + edit.start,
          end: offset + edit.end,
          content: edit.content,
        };
      }),
    );
  }

  return hasPlan
    ? applyTransformPlan({
        code,
        id,
        plan: {
          edits,
          deps,
        },
      })
    : null;
};

const getScriptLang = (block: SFCScriptBlock): ScriptLang | undefined => {
  const lang = (block.lang ?? "js").toLowerCase();

  return lang === "ts" || lang === "tsx" || lang === "js" || lang === "jsx" ? lang : undefined;
};
