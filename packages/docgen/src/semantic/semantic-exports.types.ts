export type SemanticExportedType =
  | {
      status: "resolved";

      /**
       * Source file where the exported type declaration was found.
       */
      filePath: string;

      /**
       * Declaration name after export aliasing.
       */
      typeName: string;

      /**
       * Files traversed while resolving the exported type, and the missing ones tried before them:
       * creating one of those can move the type elsewhere.
       */
      deps: string[];
    }
  | {
      status: "moduleUnresolved" | "symbolUnexported";

      /**
       * Files whose creation or change can make the type resolvable.
       */
      deps: string[];
    };
