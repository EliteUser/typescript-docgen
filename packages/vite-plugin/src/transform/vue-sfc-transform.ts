import type { SFCScriptBlock } from "@vue/compiler-sfc";

import { parse } from "@vue/compiler-sfc";

import type { TransformOptions, TransformResult } from "./transform";

import {
  applyTransformPlan,
  createVirtualBindingAllocator,
  createVirtualModuleIndexAllocator,
  planGetDocsTransform,
} from "./transform";

type VueScriptLang = "ts" | "tsx" | "js" | "jsx";

export type TransformVueSfcGetDocsOptions = {
  /**
   * Raw Vue SFC source text.
   */
  code: string;
  /**
   * Absolute or Vite-normalized Vue SFC module id.
   */
  id: string;
  /**
   * Internal transform services and behavior flags.
   */
  options: TransformOptions;
};

export const transformVueSfcGetDocs = (
  input: TransformVueSfcGetDocsOptions,
): TransformResult | null => {
  const { code, id, options } = input;
  const { descriptor, errors } = parse(code, { filename: id, sourceMap: false });
  if (errors.length > 0) {
    return null;
  }
  const blocks = [descriptor.script, descriptor.scriptSetup]
    .filter((block): block is SFCScriptBlock => block !== null && !block.src)
    .sort((a, b) => a.loc.start.offset - b.loc.start.offset);
  if (blocks.length === 0) {
    return null;
  }

  const deps: string[] = [];
  const virtualModules: string[] = [];
  const edits: Array<{ start: number; end: number; content: string }> = [];
  const allocateVirtualBinding = createVirtualBindingAllocator(code);
  const allocateVirtualModuleIndex = createVirtualModuleIndexAllocator();
  let hasPlan = false;

  for (const block of blocks) {
    const lang = getScriptLang(block);
    if (!lang) continue;
    const plan = planGetDocsTransform({
      code: block.content,
      id,
      lang,
      options: { ...options, allocateVirtualBinding, allocateVirtualModuleIndex },
    });
    if (!plan) continue;

    hasPlan = true;
    deps.push(...plan.deps);
    virtualModules.push(...plan.virtualModules);
    edits.push(
      ...plan.edits.map((edit) => ({
        start: block.loc.start.offset + edit.start,
        end: block.loc.start.offset + edit.end,
        content: edit.content,
      })),
    );
  }

  return hasPlan ? applyTransformPlan({ code, id, plan: { edits, deps, virtualModules } }) : null;
};

const getScriptLang = (block: SFCScriptBlock): VueScriptLang | undefined => {
  const lang = (block.lang ?? "js").toLowerCase();
  return lang === "ts" || lang === "tsx" || lang === "js" || lang === "jsx" ? lang : undefined;
};
