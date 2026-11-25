export const DOC_TYPE = {
  PRIMITIVE_SCALAR_NAMES: new Set(["string", "number", "boolean", "bigint", "symbol", "object"]),
} as const;

export const ErrorMessages = {
  UNHANDLED_VARIANT: (value: unknown) => {
    return `Unhandled DocType variant: ${JSON.stringify(value)}`;
  },
} as const;
