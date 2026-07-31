import type { DocProperty, DocTagValue, DocType } from "@synthfall/oxc-ts-docgen";

export type ArgDescriptionTag = {
  /**
   * Human-readable label for the rendered tag block.
   */
  label: string;
  /**
   * Optional tag body shown after the label.
   */
  value: string;
};

export type ArgRow = {
  /**
   * Displayed property name.
   */
  name: string;
  /**
   * Structured property type rendered in the type column.
   */
  docType: DocType;
  /**
   * Whether the property is required.
   */
  required: boolean;
  /**
   * Display-ready default value.
   */
  defaultValue: string;
  /**
   * Display-ready property description.
   */
  description: string;
  /**
   * JSDoc tags rendered as highlighted description blocks.
   */
  descriptionTags: ArgDescriptionTag[];
};

export const toRows = (properties: DocProperty[]): ArgRow[] => {
  return properties.map((prop) => ({
    name: prop.name,
    docType: prop.type,
    required: !prop.optional,
    defaultValue: prop.defaultValue ?? "-",
    description: prop.description,
    descriptionTags: toDescriptionTags(prop.tags),
  }));
};

const toDescriptionTags = (tags: Record<string, DocTagValue>): ArgDescriptionTag[] => {
  const value = tags.deprecated;
  return value === undefined ? [] : [{ label: "Deprecated", value: formatTagValue(value) }];
};

const formatTagValue = (value: DocTagValue): string => {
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
