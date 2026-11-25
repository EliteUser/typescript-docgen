export const DiagnosticMessages = {
  UNRESOLVED_HERITAGE: (typeText: string, typeName: string) => {
    return `Could not resolve type "${typeText}", so "${typeName}" lacks the properties it adds.`;
  },
} as const;
