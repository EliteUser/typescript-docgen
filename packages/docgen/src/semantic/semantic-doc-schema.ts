import type * as TypeScript from "typescript";

import { resolve as resolvePath } from "node:path";

import type { DocgenConfig } from "../config";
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
import type { TypeScriptSemanticService } from "./semantic-service";

import { isIgnoredTypeName } from "../config";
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

type TargetDeclaration = SemanticTargetDeclaration;

type EntryContext = SemanticResolverContext & { program: TypeScript.Program };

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
  declarations: TargetDeclaration[];
  declaration: TargetDeclaration;
};

type SemanticRoot = {
  service: TypeScriptSemanticService;
  ts: typeof TypeScript;
  checker: TypeScript.TypeChecker;
  program: TypeScript.Program;
  sourceFile: TypeScript.SourceFile;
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
  targetDeclarations: TargetDeclaration[];
};

type RecoverEntryPropertiesOptions = {
  context: SemanticResolverContext;
  typeNode: TypeScript.TypeNode;
  targetDeclarations: TargetDeclaration[];
  unresolved: TypeScript.Node[];
};

type IsIgnoredPropertyContainerOptions = {
  context: SemanticResolverContext;
  declaration: TypeScript.Node | undefined;
  ignoredByLocalName: ReadonlySet<TypeScript.Node>;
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
  context: EntryContext;
  declarations: readonly TargetDeclaration[];
  unresolved: TypeScript.Node[];
};

type IsLibraryUtilityTypeOptions = {
  ts: typeof TypeScript;
  program: TypeScript.Program;
  symbol: TypeScript.Symbol;
  declaration: TypeScript.Declaration;
};

type BuildReferenceTargetOptions = {
  context: EntryContext;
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
    service,
    ts,
    checker,
    program,
    sourceFile,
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
        return service.resolveModule(specifier, fromFile).candidates;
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

  const { ts, checker, program, rootFile, target } = root;
  const { symbol, declarations, declaration } = target;
  const context: EntryContext = {
    ts,
    checker,
    program,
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
          typeParameters: [],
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
        links,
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
  declaration: TargetDeclaration,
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
  declaration: TargetDeclaration,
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
  declarations: TargetDeclaration[],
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

    return rows.filter((property) => shouldKeepSemanticProperty(property, config));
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
  const { context, declaration, ignoredByLocalName } = options;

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
          file: getPresetDeclarationFile(context.links.program, declaration),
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
  const { ts, checker, config } = context;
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
      const located = checker.getSymbolAtLocation(name);
      const symbol =
        located && located.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(located)
          : located;
      symbol?.declarations?.forEach((declaration) => ignored.add(declaration));
    }

    ts.forEachChild(node, visit);
  };
  declarations.forEach(visit);

  return ignored;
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

  const { ts, program, config } = context;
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
    !context.program.isSourceFileDefaultLibrary(declaration.getSourceFile())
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
    if (
      key === "target" ||
      key === "source" ||
      key === "description" ||
      key === "tags" ||
      key === "defaultValue"
    ) {
      return undefined;
    }

    return value;
  });
};
