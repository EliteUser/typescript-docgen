import type * as TypeScript from "typescript";

import { resolve as resolvePath } from "node:path";

import type { DocgenConfig, DocgenPresetName } from "../config";
import type { TypeResolver } from "../resolver";
import type {
  DocEntry,
  DocHeritageReference,
  DocProperty,
  DocSchema,
  DocType,
  DocTypeParam,
  DocTypeReferenceTarget,
} from "../schema";
import type { ResolverDiagnostic } from "../utils";
import type { SemanticResolverContext } from "./semantic-doc-type-builder.types";
import type { SemanticReferenceLinks, SemanticTargetDeclaration } from "./semantic-reference.types";

import { isIgnoredTypeName, isPresetDeclarationFile } from "../config";
import {
  createUnionDocType,
  uniqueDocTypesBy,
  visitDocTypeChildren,
  flattenUnion,
  mergeUnionProperties,
  unionOrFallback,
} from "../model";
import { normalizePath, filterEntryProperties } from "../utils";
import { collectReachableFiles } from "./semantic-dependencies";
import { DiagnosticMessages } from "./semantic-doc-schema.constants";
import {
  buildSemanticDocType,
  getOrderedUnionMembers,
  isSemanticObjectLikeType,
} from "./semantic-doc-type-builder";
import {
  buildSemanticProperty,
  getSemanticPropertyCandidates,
  getSemanticPropertyName,
  shouldKeepSemanticProperty,
} from "./semantic-property-builder";
import {
  buildMissingModuleDiagnostic,
  findModuleSpecifier,
  isSemanticTargetDeclaration,
  recordMissingModule,
  semanticDeclarationTarget,
  semanticTargetKey,
} from "./semantic-reference";
import {
  getPresetDeclarationFile,
  getSemanticJSDoc,
  isProjectSemanticDeclaration,
  semanticSourceLocation,
} from "./semantic-source";
import { buildSignatureRows, buildTypeNodeAnnotation } from "./semantic-type-annotation";

type SemanticEntryRequest = {
  config: DocgenConfig;
  resolver: TypeResolver;
  filePath: string;
  typeName: string;
  sourceText?: string;
};

type SemanticEntryResult = {
  entry: DocEntry;
  diagnostics: ResolverDiagnostic[];
};

type SemanticTarget = {
  symbol: TypeScript.Symbol;
  declarations: SemanticTargetDeclaration[];
  declaration: SemanticTargetDeclaration;
};

type SemanticRoot = {
  ts: typeof TypeScript;
  checker: TypeScript.TypeChecker;
  rootFile: string;
  target: SemanticTarget;
};

type SemanticSchemaResult = {
  schema: DocSchema;
  diagnostics: ResolverDiagnostic[];

  /**
   * Files reached from the target, including missing ones its imports looked for.
   */
  files: string[];
};

type BuildEnumMemberTypeOptions = {
  checker: TypeScript.TypeChecker;
  member: TypeScript.EnumMember;
  name: string;
  sourceFile: TypeScript.SourceFile;
};

type BuildEntryPropertiesOptions = {
  context: SemanticResolverContext;
  type: TypeScript.Type;
  targetDeclarations: SemanticTargetDeclaration[];
};

type RecoverEntryPropertiesOptions = {
  context: SemanticResolverContext;
  typeNode: TypeScript.TypeNode;
  targetDeclarations: SemanticTargetDeclaration[];
  unresolved: TypeScript.Node[];
};

type IsIgnoredPropertyContainerOptions = {
  context: SemanticResolverContext;
  declaration: TypeScript.Node | undefined;
  ignoredByLocalName: ReadonlySet<TypeScript.Node>;

  /**
   * An explicitly included property is hidden only by `ignoreTypes`, not by presets.
   */
  isExplicit?: boolean;
};

/**
 * The names each type parameter in scope brings.
 */
type TypeArgumentNames = ReadonlyMap<TypeScript.Symbol, readonly string[]>;

type FindExplicitNamesOptions = {
  context: SemanticResolverContext;
  declarations: readonly TypeScript.Node[];

  /**
   * Gets the types met under an ignored name in the declarations the documented type is built from.
   */
  ignoredByLocalName: Set<TypeScript.Node>;
};

type BuildObjectAliasTypeOptions = {
  context: SemanticResolverContext;
  declaration: TypeScript.TypeAliasDeclaration;
  properties: DocProperty[];
};

type BuildScalarAliasTypeOptions = {
  context: SemanticResolverContext;
  declaration: TypeScript.TypeAliasDeclaration;
  type: TypeScript.Type;
};

type BuildHeritageReferencesOptions = {
  context: SemanticResolverContext;
  declarations: readonly SemanticTargetDeclaration[];
  unresolved: TypeScript.Node[];
};

type IsLibraryUtilityTypeOptions = {
  ts: typeof TypeScript;
  program: TypeScript.Program;
  symbol: TypeScript.Symbol;
  declaration: TypeScript.Declaration;
};

type BuildReferenceTargetOptions = {
  context: SemanticResolverContext;
  symbol: TypeScript.Symbol | undefined;
  declaration: TypeScript.Declaration | undefined;
};

type BuildTargetEntryOptions = {
  root: SemanticRoot;
  config: DocgenConfig;
  typeName: string;
  links: SemanticReferenceLinks;
};

type FindTargetSymbolOptions = {
  ts: typeof TypeScript;
  checker: TypeScript.TypeChecker;
  sourceFile: TypeScript.SourceFile;
  typeName: string;
};

type BuildUnresolvedDiagnosticOptions = {
  context: SemanticResolverContext;
  node: TypeScript.Node;
  typeName: string;
};

const emptySchemaResult = (diagnostics: ResolverDiagnostic[] = []): SemanticSchemaResult => {
  return {
    schema: {
      version: 1,
      entries: [],
      related: [],
    },
    diagnostics,
    files: [],
  };
};

/**
 * Builds a schema from one program: related types come from the symbols the surviving references
 * point to, so they need no lookup by name.
 */
export const buildSemanticDocSchema = (request: SemanticEntryRequest): SemanticSchemaResult => {
  const { config, resolver, filePath, typeName, sourceText } = request;
  const service = resolver.getProjectSemanticService(filePath);

  if (sourceText !== undefined) {
    service.updateFile(filePath, sourceText);
  }

  const readFailure = service.ensureFile(filePath);

  if (readFailure) {
    return emptySchemaResult([readFailure]);
  }

  const program = service.getProgram();
  const sourceFile = program?.getSourceFile(normalizePath(resolvePath(filePath)));

  if (!program || !sourceFile) {
    return emptySchemaResult();
  }

  const rootFile = normalizePath(filePath);
  const rootSyntaxError = service.checkSyntax({
    program,
    sourceFile,
    filePath: rootFile,
  });

  if (rootSyntaxError) {
    return emptySchemaResult([rootSyntaxError]);
  }

  const ts = service.getTypeScript();
  const checker = program.getTypeChecker();
  const target = findTargetSymbol({
    ts,
    checker,
    sourceFile,
    typeName,
  });

  if (!target) {
    return emptySchemaResult();
  }

  const root: SemanticRoot = {
    ts,
    checker,
    rootFile,
    target,
  };
  const links: SemanticReferenceLinks = {
    program,
    rootSourceFile: sourceFile,
    rootFile,
    symbols: new Map(),
    missingModules: new Map(),
  };
  const files = collectReachableFiles(
    {
      ts,
      checker,
      findModuleCandidates: (specifier, fromFile) => {
        return service.findModuleCandidates(specifier, fromFile);
      },
    },
    target.symbol.declarations ?? [],
  );
  const primary = buildTargetEntry({
    root,
    config,
    typeName,
    links,
  });

  /* TypeScript recovers from syntax errors, so a type reached through a broken file is reported. */
  const diagnostics = [
    ...primary.diagnostics,
    ...[...files].flatMap((file) => {
      const reached = program.getSourceFile(file);
      const syntaxError =
        reached &&
        service.checkSyntax({
          program,
          sourceFile: reached,
        });

      return syntaxError ? [syntaxError] : [];
    }),
  ];
  const related: DocEntry[] = [];
  const seen = new Set([
    semanticTargetKey(semanticDeclarationTarget(target.declarations[0], links)),
  ]);
  const queue = [primary.entry];

  for (const entry of queue) {
    for (const reference of collectReferenceTargets(entry)) {
      const key = semanticTargetKey(reference);
      const symbol = links.symbols.get(key);

      if (seen.has(key) || !symbol) {
        continue;
      }

      seen.add(key);
      const declarations = (symbol.declarations ?? []).filter((candidate) =>
        isSemanticTargetDeclaration(ts, candidate),
      );
      const built = buildTargetEntry({
        root: {
          ...root,
          rootFile: reference.filePath,
          target: {
            symbol,
            declarations,
            declaration: declarations[0],
          },
        },
        config,
        typeName: reference.name,
        links,
      });
      const syntaxError = service.checkSyntax({
        program,
        sourceFile: declarations[0].getSourceFile(),
        filePath: reference.filePath,
      });
      diagnostics.push(...built.diagnostics, ...(syntaxError ? [syntaxError] : []));
      related.push(built.entry);
      queue.push(built.entry);
    }
  }

  return {
    schema: {
      version: 1,
      entries: [primary.entry],
      related,
    },
    diagnostics: [...diagnostics, ...links.missingModules.values()],
    files: [...files],
  };
};

const collectReferenceTargets = (entry: DocEntry): DocTypeReferenceTarget[] => {
  const targets: DocTypeReferenceTarget[] = [];
  const visit = (type: DocType): void => {
    if (type.kind === "reference" && type.target) {
      targets.push(type.target);
    }

    visitDocTypeChildren(type, visit);
  };
  visit(entry.type);

  for (const property of entry.properties) {
    visit(property.type);
  }

  for (const { constraint, default: defaultType } of entry.typeParameters) {
    if (constraint) {
      visit(constraint);
    }

    if (defaultType) {
      visit(defaultType);
    }
  }

  return targets.sort((first, second) => {
    return first.name.localeCompare(second.name) || first.filePath.localeCompare(second.filePath);
  });
};

const buildTargetEntry = (options: BuildTargetEntryOptions): SemanticEntryResult => {
  const { root, config, typeName, links } = options;

  const { ts, checker, rootFile, target } = root;
  const { symbol, declarations, declaration } = target;
  const context: SemanticResolverContext = {
    ts,
    checker,
    rootFile,
    config,
    targetDeclarations: new Set(declarations),
    links,
  };
  const jsdoc = getSemanticJSDoc({
    context,
    subject: symbol,
  });
  const common = {
    name: typeName,
    description: jsdoc.description,
    tags: jsdoc.tags,
    typeParameters: buildTypeParameters(context, declaration),
    source: {
      ...semanticSourceLocation(findDeclarationKeyword(ts, declaration) ?? declaration),
      filePath: rootFile,
    },
  };

  if (ts.isEnumDeclaration(declaration)) {
    const properties = buildEnumMembers(context, declarations);
    const members = properties.map((property) => property.type);

    return {
      entry: filterEntryProperties({
        entry: {
          ...common,
          kind: "enum",
          properties,
          type:
            members.length > 0
              ? {
                  kind: "union",
                  members,
                }
              : {
                  kind: "intrinsic",
                  name: "never",
                },
        },
        config,
        rootFile,
      }),
      diagnostics: [],
    };
  }

  const type = checker.getDeclaredTypeOfSymbol(symbol);
  const unresolved: TypeScript.Node[] = [];
  const toDiagnostics = () => {
    return unresolved.map((node) => {
      recordMissingModule({
        context,
        located: checker.getSymbolAtLocation(node),
      });

      return buildUnresolvedDiagnostic({
        context,
        node,
        typeName,
      });
    });
  };
  /* An interface is a table even when it can be called: its call signatures become rows. */
  const { properties, inheritedNames } =
    isSemanticObjectLikeType({
      context,
      type,
    }) || ts.isInterfaceDeclaration(declaration)
      ? buildEntryProperties({
          context,
          type,
          targetDeclarations: declarations,
        })
      : ts.isTypeAliasDeclaration(declaration) && type.flags & ts.TypeFlags.Any
        ? recoverEntryProperties({
            context,
            typeNode: declaration.type,
            targetDeclarations: declarations,
            unresolved,
          })
        : {
            properties: undefined,
            inheritedNames: undefined,
          };

  if (ts.isInterfaceDeclaration(declaration)) {
    const heritage = buildHeritageReferences({
      context,
      declarations,
      unresolved,
    });

    return {
      entry: filterEntryProperties({
        entry: {
          ...common,
          kind: "interface",
          properties: properties ?? [],
          type: {
            kind: "object",
            properties: properties ?? [],
          },
          ...(heritage.length > 0 ? { heritage } : {}),
        },
        config,
        rootFile,
        inheritedNames,
      }),
      diagnostics: toDiagnostics(),
    };
  }

  return {
    entry: filterEntryProperties({
      entry: {
        ...common,
        kind: "typeAlias",
        properties: properties ?? [],
        type: properties
          ? buildObjectAliasType({
              context,
              declaration,
              properties,
            })
          : buildScalarAliasType({
              context,
              declaration,
              type,
            }),
      },
      config,
      rootFile,
      inheritedNames,
    }),
    diagnostics: toDiagnostics(),
  };
};

const findTargetSymbol = (options: FindTargetSymbolOptions): SemanticTarget | undefined => {
  const { ts, checker, sourceFile, typeName } = options;

  const symbol = checker.resolveName(typeName, sourceFile, ts.SymbolFlags.Type, false);
  const declarations = (symbol?.declarations ?? []).filter((candidate) =>
    isSemanticTargetDeclaration(ts, candidate),
  );
  const declaration = declarations.find((candidate) => candidate.getSourceFile() === sourceFile);

  return symbol && declaration
    ? {
        symbol,
        declarations,
        declaration,
      }
    : undefined;
};

const findDeclarationKeyword = (
  ts: typeof TypeScript,
  declaration: SemanticTargetDeclaration,
): TypeScript.Node | undefined => {
  return declaration.getChildren(declaration.getSourceFile()).find((child) => {
    return (
      child.kind === ts.SyntaxKind.InterfaceKeyword ||
      child.kind === ts.SyntaxKind.TypeKeyword ||
      child.kind === ts.SyntaxKind.EnumKeyword
    );
  });
};

const buildTypeParameters = (
  context: SemanticResolverContext,
  declaration: SemanticTargetDeclaration,
): DocTypeParam[] => {
  if (context.ts.isEnumDeclaration(declaration)) {
    return [];
  }

  const convert = (typeNode: TypeScript.TypeNode | undefined): DocType | undefined => {
    return (
      typeNode &&
      (buildTypeNodeAnnotation({
        context,
        typeNode,
      }) ??
        buildSemanticDocType({
          context,
          type: context.checker.getTypeFromTypeNode(typeNode),
          depth: 0,
        }))
    );
  };

  return (declaration.typeParameters ?? []).map((parameter) => {
    return {
      name: parameter.name.text,
      constraint: convert(parameter.constraint),
      default: convert(parameter.default),
    };
  });
};

const buildEnumMembers = (
  context: SemanticResolverContext,
  declarations: SemanticTargetDeclaration[],
): DocProperty[] => {
  const { ts, checker } = context;

  return declarations.filter(ts.isEnumDeclaration).flatMap((declaration) => {
    return declaration.members.map((member) => {
      const sourceFile = member.getSourceFile();
      const name = member.name.getText(sourceFile).replace(/^['"]|['"]$/g, "");
      const symbol = checker.getSymbolAtLocation(member.name);
      const jsdoc = symbol
        ? getSemanticJSDoc({
            context,
            subject: symbol,
          })
        : {
            description: "",
            tags: {},
            defaultValue: undefined,
          };

      return {
        name,
        type: buildEnumMemberType({
          checker,
          member,
          name,
          sourceFile,
        }),
        optional: false,
        readonly: true,
        description: jsdoc.description,
        tags: jsdoc.tags,
        defaultValue: jsdoc.defaultValue,
        source: semanticSourceLocation(member),
      };
    });
  });
};

const buildEnumMemberType = (options: BuildEnumMemberTypeOptions): DocType => {
  const { checker, member, name, sourceFile } = options;

  const value = checker.getConstantValue(member);

  if (typeof value === "string") {
    return {
      kind: "literal",
      value: `'${value}'`,
    };
  }

  if (typeof value === "number") {
    return {
      kind: "literal",
      value: String(value),
    };
  }

  return member.initializer
    ? {
        kind: "unresolved",
        text: member.initializer.getText(sourceFile),
      }
    : {
        kind: "literal",
        value: name,
      };
};

const buildEntryProperties = (
  options: BuildEntryPropertiesOptions,
): {
  properties: DocProperty[];
  inheritedNames: Set<string>;
} => {
  const { context, type, targetDeclarations } = options;

  const { ts, config } = context;
  const owners = new Set<TypeScript.Node>(targetDeclarations);
  const ownNames = new Set<string>();
  const ignoredByLocalName = findIgnoredByLocalName(context, targetDeclarations);
  const explicitNames = findExplicitNames({
    context,
    declarations: targetDeclarations,
    ignoredByLocalName,
  });
  const isOwn = (declaration: TypeScript.Node) => {
    return Boolean(ts.findAncestor(declaration, (node) => owners.has(node)));
  };
  const buildMember = (member: TypeScript.Type): DocProperty[] => {
    for (const declaration of member.symbol?.declarations ?? []) {
      owners.add(declaration);
    }

    const rows = getSemanticPropertyCandidates(context, member)
      .filter((candidate) => {
        return !isIgnoredPropertyContainer({
          context,
          declaration: candidate.declarations[0],
          ignoredByLocalName,
          isExplicit: explicitNames.has(candidate.symbol.name),
        });
      })
      .map((candidate) => {
        if (candidate.declarations.some(isOwn)) {
          ownNames.add(getSemanticPropertyName(ts, candidate.symbol));
        }

        return buildSemanticProperty({
          context,
          candidate,
        });
      });

    /* Signatures go where they were written among the members of their declaration. */
    for (const { row, declaration } of buildSignatureRows({
      context,
      type: member,
      depth: 0,
    })) {
      if (
        isIgnoredPropertyContainer({
          context,
          declaration,
          ignoredByLocalName,
        })
      ) {
        continue;
      }

      if (isOwn(declaration)) {
        ownNames.add(row.name);
      }

      const at = row.source;
      const next = rows.findIndex(({ source }) => {
        return (
          source !== undefined &&
          at !== undefined &&
          source.filePath === at.filePath &&
          (source.line > at.line || (source.line === at.line && source.column > at.column))
        );
      });
      rows.splice(next < 0 ? rows.length : next, 0, row);
    }

    return rows.filter((property) => {
      return explicitNames.has(property.name) || shouldKeepSemanticProperty(property, config);
    });
  };
  const properties = type.isUnion()
    ? mergeUnionMembers(getOrderedUnionMembers(context, type).map(buildMember))
    : buildMember(type);

  return {
    properties,
    inheritedNames: new Set(
      properties.map((property) => property.name).filter((name) => !ownNames.has(name)),
    ),
  };
};

const mergeUnionMembers = (members: DocProperty[][]): DocProperty[] => {
  const merged: DocProperty[] = [];

  for (const properties of members) {
    mergeUnionProperties({
      target: merged,
      additions: properties,
      normalize: normalizeUnionPropertyType,
    });
  }

  return merged.map((property) => {
    return normalizeUnionPropertyType(
      members.every((properties) => properties.some(({ name }) => name === property.name))
        ? property
        : {
            ...property,
            optional: true,
          },
    );
  });
};

/**
 * An unresolved import makes a whole intersection or union `any`, which would empty the table, so
 * the properties come from the authored members that still resolve. An alias written as `any` stays
 * what it is.
 */
const recoverEntryProperties = (
  options: RecoverEntryPropertiesOptions,
): {
  properties?: DocProperty[];
  inheritedNames?: Set<string>;
} => {
  const { context, typeNode, targetDeclarations, unresolved } = options;

  const { ts, checker } = context;
  const inheritedNames = new Set<string>();
  const expanding = new Set<TypeScript.Node>();

  const visitMember = (node: TypeScript.TypeNode): DocProperty[] => {
    if (ts.isParenthesizedTypeNode(node)) {
      return visitMember(node.type);
    }

    if (ts.isIntersectionTypeNode(node)) {
      const merged = new Map<string, DocProperty>();

      for (const property of node.types.flatMap(visitMember)) {
        merged.set(property.name, property);
      }

      return [...merged.values()];
    }

    if (ts.isUnionTypeNode(node)) {
      return mergeUnionMembers(node.types.map(visitMember));
    }

    const type = checker.getTypeFromTypeNode(node);

    if (type.flags & ts.TypeFlags.Any) {
      return ts.isTypeReferenceNode(node) ? visitAnyReference(node) : [];
    }

    if (
      !isSemanticObjectLikeType({
        context,
        type,
      })
    ) {
      return [];
    }

    const member = buildEntryProperties({
      context,
      type,
      targetDeclarations,
    });
    member.inheritedNames.forEach((name) => inheritedNames.add(name));

    return member.properties;
  };

  const visitAnyReference = (node: TypeScript.TypeReferenceNode): DocProperty[] => {
    const declaration = resolveSymbol(context, node.typeName)?.declarations?.[0];

    if (!declaration) {
      unresolved.push(node.typeName);

      return [];
    }

    if (!ts.isTypeAliasDeclaration(declaration) || expanding.has(declaration)) {
      return [];
    }

    expanding.add(declaration);
    const properties = visitMember(declaration.type);
    expanding.delete(declaration);

    return properties;
  };

  const properties = visitMember(typeNode);

  return unresolved.length > 0
    ? {
        properties,
        inheritedNames,
      }
    : {};
};

const resolveSymbol = (
  context: SemanticResolverContext,
  node: TypeScript.Node,
): TypeScript.Symbol | undefined => {
  const { ts, checker } = context;

  const located = checker.getSymbolAtLocation(node);

  return located && located.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(located)
    : located;
};

const buildUnresolvedDiagnostic = (
  options: BuildUnresolvedDiagnosticOptions,
): ResolverDiagnostic => {
  const { context, node, typeName } = options;

  const { ts, checker } = context;

  const filePath = normalizePath(node.getSourceFile().fileName);
  const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0];
  const specifier = declaration && findModuleSpecifier(ts, declaration);

  if (specifier && !checker.getSymbolAtLocation(specifier)) {
    return buildMissingModuleDiagnostic(specifier.text, filePath);
  }

  return {
    code: "type-resolution-failed",
    message: DiagnosticMessages.UNRESOLVED_HERITAGE(node.getText(), typeName),
    filePath,
  };
};

const isIgnoredPropertyContainer = (options: IsIgnoredPropertyContainerOptions): boolean => {
  const { context, declaration, ignoredByLocalName, isExplicit } = options;

  const { ts } = context;
  const container = ts.findAncestor(
    declaration,
    (node): node is TypeScript.InterfaceDeclaration | TypeScript.TypeAliasDeclaration => {
      return ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);
    },
  );

  return container
    ? ignoredByLocalName.has(container) ||
        isIgnoredTypeName({
          config: context.config,
          name: container.name.text,
          file: isExplicit
            ? undefined
            : getPresetDeclarationFile(context.links.program, declaration),
        })
    : false;
};

/**
 * The declarations the documented type refers to under a name `ignoreTypes` lists. An import can
 * rename a type, so the name used here may not be the one it was declared with.
 */
const findIgnoredByLocalName = (
  context: SemanticResolverContext,
  declarations: readonly TypeScript.Node[],
): Set<TypeScript.Node> => {
  const { ts, config } = context;
  const ignored = new Set<TypeScript.Node>();
  const visit = (node: TypeScript.Node): void => {
    const name = ts.isTypeReferenceNode(node)
      ? node.typeName
      : ts.isExpressionWithTypeArguments(node)
        ? node.expression
        : undefined;

    if (
      name &&
      isIgnoredTypeName({
        config,
        name: name.getText(),
        file: undefined,
      })
    ) {
      for (const declaration of resolveSymbol(context, name)?.declarations ?? []) {
        ignored.add(declaration);
      }
    }

    ts.forEachChild(node, visit);
  };
  declarations.forEach(visit);

  return ignored;
};

/**
 * The properties the author included by name: keys written in a `Pick` and `children` of React's
 * `PropsWithChildren`. The checker does not tell them from mass-inherited ones, so they come from
 * the written type, only through the parts that give the type its own properties.
 */
const findExplicitNames = (options: FindExplicitNamesOptions): Set<string> => {
  const { context, declarations, ignoredByLocalName } = options;

  const { ts, checker, config, links } = context;
  const read = new Map<TypeScript.Node, Map<string, readonly string[]>>();

  /* A declaration is read once per set of argument names: reading it on every path to it doubles the
   * work with each level of repeated parts. */
  const readDeclaration = (
    declaration: TypeScript.TypeAliasDeclaration | TypeScript.InterfaceDeclaration,
    typeArguments: readonly (readonly string[])[],
  ): readonly string[] => {
    const results = read.get(declaration) ?? new Map<string, readonly string[]>();
    const key = JSON.stringify(typeArguments);
    const known = results.get(key);

    if (known) {
      return known;
    }

    /* A type that refers to itself adds nothing. */
    read.set(declaration, results.set(key, []));

    const scope = new Map<TypeScript.Symbol, readonly string[]>();

    declaration.typeParameters?.forEach((parameter, index) => {
      const symbol = checker.getSymbolAtLocation(parameter.name);

      if (symbol) {
        scope.set(symbol, typeArguments[index] ?? visitAll([parameter.default], scope));
      }
    });

    const parts = ts.isTypeAliasDeclaration(declaration)
      ? [declaration.type]
      : (declaration.heritageClauses ?? []).flatMap((clause) => [...clause.types]);
    const names = visitAll(parts, scope);
    results.set(key, names);

    return names;
  };

  const visitReference = (
    node: TypeScript.TypeReferenceNode | TypeScript.ExpressionWithTypeArguments,
    scope: TypeArgumentNames,
  ): readonly string[] => {
    const name = ts.isTypeReferenceNode(node) ? node.typeName : node.expression;
    const symbol = resolveSymbol(context, name);
    const argument = symbol && scope.get(symbol);

    if (argument) {
      return argument;
    }

    if (!symbol?.declarations) {
      return [];
    }

    if (
      isIgnoredTypeName({
        config,
        name: name.getText(),
        file: undefined,
      })
    ) {
      symbol.declarations.forEach((declaration) => ignoredByLocalName.add(declaration));

      return [];
    }

    const typeArguments = (node.typeArguments ?? []).map((type) => visitAll([type], scope));
    const [source, keys] = typeArguments;
    const keysNode = node.typeArguments?.[1];
    const file = getPresetDeclarationFile(links.program, symbol.declarations[0]);
    const isHelper = (helper: string, preset: DocgenPresetName): boolean => {
      return (
        symbol.name === helper && file !== undefined && isPresetDeclarationFile([preset], file)
      );
    };

    if (keysNode && isHelper("Pick", "typescript")) {
      return keys;
    }

    if (keysNode && isHelper("Omit", "typescript")) {
      /* The checker knows computed keys, the names know the keys behind a type parameter. */
      const omitted = checker.getTypeFromTypeNode(keysNode);

      return source.filter((key) => {
        return (
          !keys.includes(key) &&
          !checker.isTypeAssignableTo(checker.getStringLiteralType(key), omitted)
        );
      });
    }

    const names = symbol.declarations.flatMap((declaration) => {
      return ts.isTypeAliasDeclaration(declaration) || ts.isInterfaceDeclaration(declaration)
        ? readDeclaration(declaration, typeArguments)
        : [];
    });

    /* A wrapper can drop keys through `Omit<T, keyof K>` only after K is instantiated. */
    if (
      names.length &&
      typeArguments.length &&
      isProjectSemanticDeclaration(symbol.declarations[0])
    ) {
      const result = checker.getTypeFromTypeNode(node);

      if (result.flags & ts.TypeFlags.Object) {
        return names.filter((key) => checker.getPropertyOfType(result, key));
      }
    }

    return isProjectSemanticDeclaration(node) && isHelper("PropsWithChildren", "react")
      ? ["children", ...names]
      : names;
  };

  const visit = (node: TypeScript.Node, scope: TypeArgumentNames): readonly string[] => {
    if (ts.isTypeReferenceNode(node) || ts.isExpressionWithTypeArguments(node)) {
      return visitReference(node, scope);
    }

    if (ts.isParenthesizedTypeNode(node)) {
      return visit(node.type, scope);
    }

    if (ts.isIntersectionTypeNode(node) || ts.isUnionTypeNode(node)) {
      return visitAll(node.types, scope);
    }

    /* `{ [K in keyof T]: … }` keeps the properties of `T`. */
    if (ts.isMappedTypeNode(node)) {
      const keys = node.typeParameter.constraint;

      return keys && ts.isTypeOperatorNode(keys) ? visit(keys.type, scope) : [];
    }

    /* Only the keys of `Pick` and `Omit` lead to a literal; a package writes them for itself. */
    return ts.isLiteralTypeNode(node) &&
      ts.isStringLiteral(node.literal) &&
      isProjectSemanticDeclaration(node)
      ? [node.literal.text]
      : [];
  };

  /* Sorted and without repeats, so equal sets of names give one key above. */
  const visitAll = (
    nodes: readonly (TypeScript.Node | undefined)[],
    scope: TypeArgumentNames,
  ): readonly string[] => {
    const names = nodes.flatMap((node) => (node ? visit(node, scope) : []));

    return [...new Set(names)].sort();
  };

  const names = declarations.flatMap((declaration) => {
    return ts.isTypeAliasDeclaration(declaration) || ts.isInterfaceDeclaration(declaration)
      ? readDeclaration(declaration, [])
      : [];
  });

  return new Set(config.externalTypes === "ignore" ? [] : names);
};

const buildObjectAliasType = (options: BuildObjectAliasTypeOptions): DocType => {
  const { context, declaration, properties } = options;

  const { ts } = context;
  let typeNode: TypeScript.TypeNode = declaration.type;

  while (ts.isParenthesizedTypeNode(typeNode)) {
    typeNode = typeNode.type;
  }

  const annotation =
    ts.isUnionTypeNode(typeNode) || properties.length === 0
      ? buildTypeNodeAnnotation({
          context,
          typeNode,
        })
      : undefined;

  return (
    annotation ?? {
      kind: "object",
      properties,
    }
  );
};

const buildScalarAliasType = (options: BuildScalarAliasTypeOptions): DocType => {
  const { context, declaration, type } = options;

  const annotation = buildTypeNodeAnnotation({
    context,
    typeNode: declaration.type,
  });

  return annotation?.kind === "union"
    ? annotation
    : buildSemanticDocType({
        context,
        type,
        depth: 0,
      });
};

const buildHeritageReferences = (
  options: BuildHeritageReferencesOptions,
): DocHeritageReference[] => {
  const { context, declarations, unresolved } = options;

  const { ts, links, config } = context;
  const { program } = links;
  const references: DocHeritageReference[] = [];
  const visited = new Set<TypeScript.Declaration>();

  const visit = (declaration: TypeScript.InterfaceDeclaration): void => {
    if (visited.has(declaration)) {
      return;
    }

    visited.add(declaration);

    for (const clause of declaration.heritageClauses ?? []) {
      for (const parent of clause.types) {
        visitParent(parent);
      }
    }
  };

  const visitParent = (parent: TypeScript.ExpressionWithTypeArguments): void => {
    const { expression } = parent;
    const name = expression.getText(parent.getSourceFile());
    const symbol = resolveSymbol(context, expression);
    const declared = symbol?.declarations?.[0];
    const isProject = isProjectSemanticDeclaration(declared);
    const reference = (reason: DocHeritageReference["reason"]): DocHeritageReference => {
      const target = buildReferenceTarget({
        context,
        symbol,
        declaration: declared,
      });

      return {
        name,
        reason,
        source: semanticSourceLocation(expression),
        ...(target ? { target } : {}),
      };
    };

    if (
      declared &&
      symbol &&
      isLibraryUtilityType({
        ts,
        program,
        symbol,
        declaration: declared,
      })
    ) {
      return;
    }

    const file = getPresetDeclarationFile(program, declared);
    const declaredName = declared && ts.getNameOfDeclaration(declared);

    if (
      [name, declaredName?.getText()].some((candidate) => {
        return (
          candidate !== undefined &&
          isIgnoredTypeName({
            config,
            name: candidate,
            file,
          })
        );
      })
    ) {
      references.push(reference("ignored"));

      return;
    }

    if (!declared) {
      unresolved.push(expression);
      references.push(reference("unresolved"));

      return;
    }

    if (!isProject) {
      if (config.externalTypes !== "resolve") {
        references.push(
          reference(config.externalTypes === "ignore" ? "ignored" : "externalReference"),
        );
      }

      return;
    }

    for (const candidate of symbol?.declarations ?? []) {
      if (ts.isInterfaceDeclaration(candidate)) {
        visit(candidate);
      }
    }
  };

  for (const declaration of declarations) {
    if (ts.isInterfaceDeclaration(declaration)) {
      visit(declaration);
    }
  }

  return references;
};

/**
 * `Partial<T>` and its kind only describe `T`, so a clause using them is not a parent of its own.
 */
const isLibraryUtilityType = (options: IsLibraryUtilityTypeOptions): boolean => {
  const { ts, program, symbol, declaration } = options;

  return (
    Boolean(symbol.flags & ts.SymbolFlags.TypeAlias) &&
    program.isSourceFileDefaultLibrary(declaration.getSourceFile())
  );
};

const buildReferenceTarget = (
  options: BuildReferenceTargetOptions,
): DocTypeReferenceTarget | undefined => {
  const { context, symbol, declaration } = options;

  return symbol &&
    declaration &&
    !context.links.program.isSourceFileDefaultLibrary(declaration.getSourceFile())
    ? {
        name: symbol.getName(),
        filePath: normalizePath(declaration.getSourceFile().fileName),
      }
    : undefined;
};

const normalizeUnionPropertyType = (property: DocProperty): DocProperty => {
  return {
    ...property,
    type: normalizeMergedUnionDocType(property.type, property.optional),
  };
};

const normalizeMergedUnionDocType = (type: DocType, optional: boolean): DocType => {
  if (type.kind !== "union") {
    return type;
  }

  const kept = type.members.filter((member) => {
    return !(
      member.kind === "intrinsic" &&
      (member.name === "never" || (optional && member.name === "undefined"))
    );
  });
  const members = uniqueDocTypesBy(kept, structuralDocTypeFingerprint);

  return unionOrFallback(flattenUnion(createUnionDocType(members)), type);
};

const structuralDocTypeFingerprint = (type: DocType): string => {
  return JSON.stringify(type, (key: string, value: unknown) => {
    if (key === "source" || key === "description" || key === "tags" || key === "defaultValue") {
      return undefined;
    }

    return value;
  });
};
