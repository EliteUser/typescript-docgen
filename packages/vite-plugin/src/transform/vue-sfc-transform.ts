import type { TransformOptions, TransformResult } from "./transform";

import {
  applyTransformPlan,
  createVirtualBindingAllocator,
  createVirtualModuleIndexAllocator,
  planGetDocsTransform,
} from "./transform";

type VueScriptLang = "ts" | "tsx" | "js" | "jsx";

type VueScriptBlock = {
  /**
   * Script source without surrounding SFC tags.
   */
  code: string;
  /**
   * Start offset of the script source in the full SFC.
   */
  start: number;
  /**
   * End offset of the script source in the full SFC.
   */
  end: number;
  /**
   * Parser language inferred from the script tag.
   */
  lang: VueScriptLang;
};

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
  const blocks = findVueScriptBlocks(code);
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
    const plan = planGetDocsTransform({
      code: block.code,
      id,
      lang: block.lang,
      options: { ...options, allocateVirtualBinding, allocateVirtualModuleIndex },
    });
    if (!plan) {
      continue;
    }

    hasPlan = true;
    deps.push(...plan.deps);
    virtualModules.push(...plan.virtualModules);
    edits.push(
      ...plan.edits.map((edit) => ({
        start: block.start + edit.start,
        end: block.start + edit.end,
        content: edit.content,
      })),
    );
  }

  if (!hasPlan) {
    return null;
  }

  return applyTransformPlan({ code, id, plan: { edits, deps, virtualModules } });
};

const findVueScriptBlocks = (code: string): VueScriptBlock[] => {
  const blocks: VueScriptBlock[] = [];
  const openScriptPattern = /<script\b[^>]*>/gi;

  for (;;) {
    const openMatch = openScriptPattern.exec(code);
    if (!openMatch) {
      break;
    }

    const openTag = openMatch[0];
    const contentStart = openMatch.index + openTag.length;
    const closeScriptPattern = /<\/script\s*>/gi;
    closeScriptPattern.lastIndex = contentStart;
    const closeMatch = closeScriptPattern.exec(code);
    if (!closeMatch) {
      break;
    }

    const lang = inferVueScriptLang(openTag);
    if (lang) {
      blocks.push({
        code: code.slice(contentStart, closeMatch.index),
        start: contentStart,
        end: closeMatch.index,
        lang,
      });
    }

    openScriptPattern.lastIndex = closeMatch.index + closeMatch[0].length;
  }

  return blocks;
};

const inferVueScriptLang = (openTag: string): VueScriptLang | undefined => {
  const langMatch = openTag.match(/\blang\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
  const rawLang = (langMatch?.[1] ?? langMatch?.[2] ?? langMatch?.[3] ?? "js").toLowerCase();

  if (rawLang === "ts" || rawLang === "tsx" || rawLang === "js" || rawLang === "jsx") {
    return rawLang;
  }

  return undefined;
};
