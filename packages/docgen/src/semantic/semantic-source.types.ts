import type { DocTagValue } from "../schema";

export type JSDocData = {
  /**
   * Freeform JSDoc description text.
   */
  description: string;

  /**
   * Tag values keyed by lower-case tag name, after the configured parsers.
   */
  tags: Record<string, DocTagValue>;

  /**
   * The unparsed value of `@default` or `@defaultValue`.
   */
  defaultValue: string | undefined;
};
