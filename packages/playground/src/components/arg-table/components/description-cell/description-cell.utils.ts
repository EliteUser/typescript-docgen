import type { DocTagValue } from "@synthfall/typescript-docgen";

export const formatTagValue = (value: DocTagValue): string => {
  if (value === true || value === null) {
    return "";
  }

  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  if (Array.isArray(value)) {
    return value.map(formatTagValue).filter(Boolean).join("\n");
  }

  return JSON.stringify(value);
};
