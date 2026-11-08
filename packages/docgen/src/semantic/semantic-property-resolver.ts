import type * as TypeScript from "typescript";

import type { DocgenConfig } from "../public/config";
import type { ResolverDiagnostic } from "../resolver/module-resolver";
import type { TypeResolver } from "../resolver/resolver";
import type {
  DocEntry,
  DocHeritageReference,
  DocProperty,
  DocSchema,
  DocType,
  DocTypeParam,
  DocTypeReferenceTarget,
} from "../schema/doc-schema";
import type { SemanticResolverContext } from "./semantic-doc-type-builder";
import type { SemanticPropertyCandidate } from "./semantic-property-builder";
import type { SemanticReferenceLinks, SemanticTargetDeclaration } from "./semantic-reference";
import type { TypeScriptSemanticService } from "./semantic-service";

import { createUnionDocType, uniqueDocTypesBy } from "../model/doc-type-factory";
import { visitDocTypeChildren } from "../model/doc-type-traversal";
import { flattenUnion, mergeUnionProperties, unionOrFallback } from "../model/doc-type-utils";
import { isIgnoredTypeName } from "../resolver/ignored-types";
import { normalizePath } from "../utils/path-utils";
import { filterEntryProperties } from "../utils/prop-filter";
import { collectReachableFiles } from "./semantic-dependencies";
import {
  buildSemanticDocType,
  getOrderedUnionMembers,
  isSemanticObjectLikeType,
} from "./semantic-doc-type-builder";
import {
  buildSemanticProperty,
  getSemanticPropertyCandidates,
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
  getSemanticJSDoc,
  isProjectSemanticDeclaration,
  semanticSourceLocation,
} from "./semantic-source";
import { buildTypeNodeAnnotation } from "./semantic-type-annotation";

type TargetDeclaration = SemanticTargetDeclaration;

type EntryContext = SemanticResolverContext & { program: TypeScript.Program };

type SemanticEntryRequest = {
  config: DocgenConfig;
  resolver: TypeResolver;
  filePath: string;
  typeName: string;
  sourceText?: string;
};

type SemanticEntryResult = { entry: DocEntry | undefined; diagnostics: ResolverDiagnostic[] };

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

/**
 * Builds a complete entry from the checker alone.
 */
export const buildSemanticDocEntry = (request: SemanticEntryRequest): SemanticEntryResult => {
  const root = findSemanticRoot(request);
  if (!root) {
    return { entry: undefined, diagnostics: [] };
  }
  traceReachableFiles(request.resolver, root);
  return buildTargetEntry({ root, config: request.config, typeName: request.typeName });
};

/**
 * Builds a schema from one program: related types come from the symbols the surviving references
 * point to, so they need no lookup by name.
 */
export const buildSemanticDocSchema = (
  request: SemanticEntryRequest,
): { schema: DocSchema; diagnostics: ResolverDiagnostic[] } => {
  const { config, typeName } = request;
  const root = findSemanticRoot(request);
  if (!root) {
    return { schema: { version: 1, entries: [], related: [] }, diagnostics: [] };
  }
  traceReachableFiles(request.resolver, root);
  const rootSyntaxError = root.service.checkSyntax(root.program, root.sourceFile, root.rootFile);
  if (rootSyntaxError) {
    return { schema: { version: 1, entries: [], related: [] }, diagnostics: [rootSyntaxError] };
  }
  const links: SemanticReferenceLinks = {
    program: root.program,
    rootSourceFile: root.sourceFile,
    rootFile: root.rootFile,
    symbols: new Map(),
    missingModules: new Map(),
  };
  const primary = buildTargetEntry({ root, config, typeName, links });
  if (!primary.entry) {
    return { schema: { version: 1, entries: [], related: [] }, diagnostics: [] };
  }

  const diagnostics = [...primary.diagnostics];
  const related: DocEntry[] = [];
  const seen = new Set([
    semanticTargetKey(semanticDeclarationTarget(root.target.declarations[0], links)),
  ]);
  const queue = [primary.entry];
  for (const entry of queue) {
    for (const target of collectReferenceTargets(entry)) {
      const key = semanticTargetKey(target);
      const symbol = links.symbols.get(key);
      if (seen.has(key) || !symbol) {
        continue;
      }
      seen.add(key);
      const declarations = (symbol.declarations ?? []).filter((candidate) =>
        isSemanticTargetDeclaration(root.ts, candidate),
      );
      const built = buildTargetEntry({
        root: {
          ...root,
          rootFile: target.filePath,
          target: { symbol, declarations, declaration: declarations[0] },
        },
        config,
        typeName: target.name,
        links,
      });
      const syntaxError = root.service.checkSyntax(
        root.program,
        declarations[0].getSourceFile(),
        target.filePath,
      );
      diagnostics.push(...built.diagnostics, ...(syntaxError ? [syntaxError] : []));
      if (built.entry) {
        related.push(built.entry);
        queue.push(built.entry);
      }
    }
  }
  return {
    schema: { version: 1, entries: [primary.entry], related },
    diagnostics: [...diagnostics, ...links.missingModules.values()],
  };
};

const traceReachableFiles = (resolver: TypeResolver, root: SemanticRoot): void => {
  const { ts, checker, service, target } = root;
  resolver.traceFiles(
    collectReachableFiles(
      {
        ts,
        checker,
        findModuleCandidates: (specifier, fromFile) =>
          service.resolveModule(specifier, fromFile).candidates,
      },
      target.symbol.declarations ?? [],
    ),
  );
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
  return targets.sort(
    (first, second) =>
      first.name.localeCompare(second.name) || first.filePath.localeCompare(second.filePath),
  );
};

const findSemanticRoot = (request: SemanticEntryRequest): SemanticRoot | undefined => {
  const { resolver, filePath, typeName, sourceText } = request;
  if (sourceText !== undefined) {
    resolver.updateSemanticFile(filePath, sourceText);
  }

  const service = resolver.getSemanticService(filePath);
  const program = service.getProgram();
  const checker = program?.getTypeChecker();

  if (!program || !checker) {
    return undefined;
  }

  const rootFile = normalizePath(filePath);
  const sourceFile = program.getSourceFile(rootFile);

  if (!sourceFile) {
    return undefined;
  }

  const ts = service.getTypeScript();
  const target = findTargetSymbol({ ts, checker, sourceFile, typeName });
  return target && { service, ts, checker, program, sourceFile, rootFile, target };
};

const buildTargetEntry = (options: {
  root: SemanticRoot;
  config: DocgenConfig;
  typeName: string;
  links?: SemanticReferenceLinks;
}): SemanticEntryResult => {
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
  const jsdoc = getSemanticJSDoc({ context, subject: symbol });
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
            members.length > 0 ? { kind: "union", members } : { kind: "intrinsic", name: "never" },
        },
        config,
        rootFile,
      }),
      diagnostics: [],
    };
  }

  const type = checker.getDeclaredTypeOfSymbol(symbol);
  const unresolved: TypeScript.Node[] = [];
  const toDiagnostics = () =>
    unresolved.map((node) => {
      if (links) {
        recordMissingModule(context, links, checker.getSymbolAtLocation(node));
      }
      return buildUnresolvedDiagnostic(context, node, typeName);
    });
  const { properties, inheritedNames } = isSemanticObjectLikeType({ context, type })
    ? buildEntryProperties(context, type, declarations)
    : ts.isTypeAliasDeclaration(declaration) && type.flags & ts.TypeFlags.Any
      ? recoverEntryProperties(context, declaration.type, declarations, unresolved)
      : { properties: undefined, inheritedNames: undefined };

  if (ts.isInterfaceDeclaration(declaration)) {
    const heritage = buildHeritageReferences(context, declarations, unresolved);
    return {
      entry: filterEntryProperties({
        entry: {
          ...common,
          kind: "interface",
          properties: properties ?? [],
          type: { kind: "object", properties: properties ?? [] },
          ...(heritage.length > 0 ? { heritage } : {}),
        },
        config,
        rootFile,
        inheritedNames,
      }),
      diagnostics: toDiagnostics(),
    };
  }

  const aliasDeclaration = declaration as TypeScript.TypeAliasDeclaration;
  return {
    entry: filterEntryProperties({
      entry: {
        ...common,
        kind: "typeAlias",
        properties: properties ?? [],
        type: properties
          ? buildObjectAliasType(context, aliasDeclaration, properties)
          : buildScalarAliasType(context, aliasDeclaration, type),
      },
      config,
      rootFile,
      inheritedNames,
    }),
    diagnostics: toDiagnostics(),
  };
};

const findTargetSymbol = (options: {
  ts: typeof TypeScript;
  checker: TypeScript.TypeChecker;
  sourceFile: TypeScript.SourceFile;
  typeName: string;
}): SemanticTarget | undefined => {
  const { ts, checker, sourceFile, typeName } = options;
  const symbol = checker.resolveName(typeName, sourceFile, ts.SymbolFlags.Type, false);
  const declarations = (symbol?.declarations ?? []).filter((candidate) =>
    isSemanticTargetDeclaration(ts, candidate),
  );
  const declaration = declarations.find((candidate) => candidate.getSourceFile() === sourceFile);
  return symbol && declaration ? { symbol, declarations, declaration } : undefined;
};

const findDeclarationKeyword = (
  ts: typeof TypeScript,
  declaration: TargetDeclaration,
): TypeScript.Node | undefined =>
  declaration
    .getChildren(declaration.getSourceFile())
    .find(
      (child) =>
        child.kind === ts.SyntaxKind.InterfaceKeyword ||
        child.kind === ts.SyntaxKind.TypeKeyword ||
        child.kind === ts.SyntaxKind.EnumKeyword,
    );

const buildTypeParameters = (
  context: SemanticResolverContext,
  declaration: TargetDeclaration,
): DocTypeParam[] => {
  if (context.ts.isEnumDeclaration(declaration)) {
    return [];
  }
  const convert = (typeNode: TypeScript.TypeNode | undefined): DocType | undefined =>
    typeNode &&
    (buildTypeNodeAnnotation({ context, typeNode }) ??
      buildSemanticDocType({
        context,
        type: context.checker.getTypeFromTypeNode(typeNode),
        depth: 0,
      }));
  return (declaration.typeParameters ?? []).map((parameter) => ({
    name: parameter.name.text,
    constraint: convert(parameter.constraint),
    default: convert(parameter.default),
  }));
};

const buildEnumMembers = (
  context: SemanticResolverContext,
  declarations: TargetDeclaration[],
): DocProperty[] => {
  const { ts, checker } = context;
  return declarations.filter(ts.isEnumDeclaration).flatMap((declaration) =>
    declaration.members.map((member) => {
      const sourceFile = member.getSourceFile();
      const name = member.name.getText(sourceFile).replace(/^['"]|['"]$/g, "");
      const symbol = checker.getSymbolAtLocation(member.name);
      const jsdoc = symbol
        ? getSemanticJSDoc({ context, subject: symbol })
        : { description: "", tags: {}, defaultValue: undefined };
      return {
        name,
        type: buildEnumMemberType(checker, member, name, sourceFile),
        optional: false,
        readonly: true,
        description: jsdoc.description,
        tags: jsdoc.tags,
        defaultValue: jsdoc.defaultValue,
        source: semanticSourceLocation(member),
      };
    }),
  );
};

const buildEnumMemberType = (
  checker: TypeScript.TypeChecker,
  member: TypeScript.EnumMember,
  name: string,
  sourceFile: TypeScript.SourceFile,
): DocType => {
  const value = checker.getConstantValue(member);
  if (typeof value === "string") {
    return { kind: "literal", value: `'${value}'` };
  }
  if (typeof value === "number") {
    return { kind: "literal", value: String(value) };
  }
  return member.initializer
    ? { kind: "unresolved", text: member.initializer.getText(sourceFile) }
    : { kind: "literal", value: name };
};

const buildEntryProperties = (
  context: SemanticResolverContext,
  type: TypeScript.Type,
  targetDeclarations: TargetDeclaration[],
): { properties: DocProperty[]; inheritedNames: Set<string> } => {
  const { ts, config } = context;
  const owners = new Set<TypeScript.Node>(targetDeclarations);
  const ownNames = new Set<string>();
  const buildMember = (member: TypeScript.Type): DocProperty[] => {
    for (const declaration of member.symbol?.declarations ?? []) {
      owners.add(declaration);
    }
    return getSemanticPropertyCandidates(context, member)
      .filter((candidate) => !isIgnoredPropertyContainer(context, candidate))
      .map((candidate) => {
        const isOwn = candidate.declarations.some((declaration) =>
          ts.findAncestor(declaration, (node) => owners.has(node)),
        );
        if (isOwn) {
          ownNames.add(candidate.symbol.getName());
        }
        return buildSemanticProperty({ context, candidate });
      })
      .filter((property) => shouldKeepSemanticProperty(property, config));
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
    mergeUnionProperties(merged, properties, normalizeUnionPropertyType);
  }
  return merged.map((property) =>
    normalizeUnionPropertyType(
      members.every((properties) => properties.some(({ name }) => name === property.name))
        ? property
        : { ...property, optional: true },
    ),
  );
};

/**
 * An unresolved import makes a whole intersection or union `any`, which would empty the table, so
 * the properties come from the authored members that still resolve. An alias written as `any` stays
 * what it is.
 */
const recoverEntryProperties = (
  context: SemanticResolverContext,
  typeNode: TypeScript.TypeNode,
  targetDeclarations: TargetDeclaration[],
  unresolved: TypeScript.Node[],
): { properties?: DocProperty[]; inheritedNames?: Set<string> } => {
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
    if (!isSemanticObjectLikeType({ context, type })) {
      return [];
    }
    const member = buildEntryProperties(context, type, targetDeclarations);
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
  return unresolved.length > 0 ? { properties, inheritedNames } : {};
};

const resolveSymbol = (
  { ts, checker }: SemanticResolverContext,
  node: TypeScript.Node,
): TypeScript.Symbol | undefined => {
  const located = checker.getSymbolAtLocation(node);
  return located && located.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(located)
    : located;
};

const buildUnresolvedDiagnostic = (
  { ts, checker }: SemanticResolverContext,
  node: TypeScript.Node,
  typeName: string,
): ResolverDiagnostic => {
  const filePath = normalizePath(node.getSourceFile().fileName);
  const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0];
  const specifier = declaration && findModuleSpecifier(ts, declaration);
  if (specifier && !checker.getSymbolAtLocation(specifier)) {
    return buildMissingModuleDiagnostic(specifier.text, filePath);
  }
  return {
    code: "type-resolution-failed",
    message: `Could not resolve type "${node.getText()}", so "${typeName}" lacks the properties it adds.`,
    filePath,
  };
};

const isIgnoredPropertyContainer = (
  context: SemanticResolverContext,
  candidate: SemanticPropertyCandidate,
): boolean => {
  const declaration = candidate.declarations[0];
  const containerName = declaration ? findContainingTypeName({ context, declaration }) : undefined;
  return containerName
    ? isIgnoredTypeName({
        config: context.config,
        name: containerName,
        isProjectType: () => isProjectSemanticDeclaration(declaration),
      })
    : false;
};

const findContainingTypeName = (options: {
  context: SemanticResolverContext;
  declaration: TypeScript.Declaration;
}): string | undefined => {
  const { context } = options;
  let current: TypeScript.Node | undefined = options.declaration;

  while (current) {
    if (
      (context.ts.isInterfaceDeclaration(current) || context.ts.isTypeAliasDeclaration(current)) &&
      current.name
    ) {
      return current.name.text;
    }
    current = current.parent;
  }

  return undefined;
};

const buildObjectAliasType = (
  context: SemanticResolverContext,
  declaration: TypeScript.TypeAliasDeclaration,
  properties: DocProperty[],
): DocType => {
  const { ts } = context;
  let typeNode: TypeScript.TypeNode = declaration.type;
  while (ts.isParenthesizedTypeNode(typeNode)) {
    typeNode = typeNode.type;
  }
  const annotation =
    ts.isUnionTypeNode(typeNode) || properties.length === 0
      ? buildTypeNodeAnnotation({ context, typeNode })
      : undefined;
  return annotation ?? { kind: "object", properties };
};

const buildScalarAliasType = (
  context: SemanticResolverContext,
  declaration: TypeScript.TypeAliasDeclaration,
  type: TypeScript.Type,
): DocType => {
  const annotation = buildTypeNodeAnnotation({ context, typeNode: declaration.type });
  return annotation?.kind === "union"
    ? annotation
    : buildSemanticDocType({ context, type, depth: 0 });
};

const buildHeritageReferences = (
  context: EntryContext,
  declarations: readonly TargetDeclaration[],
  unresolved: TypeScript.Node[],
): DocHeritageReference[] => {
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
      const target = buildReferenceTarget(context, symbol, declared);
      return {
        name,
        reason,
        source: semanticSourceLocation(expression),
        ...(target ? { target } : {}),
      };
    };

    if (declared && symbol && isLibraryUtilityType(ts, program, symbol, declared)) {
      return;
    }
    if (isIgnoredTypeName({ config, name, isProjectType: () => isProject })) {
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
const isLibraryUtilityType = (
  ts: typeof TypeScript,
  program: TypeScript.Program,
  symbol: TypeScript.Symbol,
  declaration: TypeScript.Declaration,
): boolean =>
  Boolean(symbol.flags & ts.SymbolFlags.TypeAlias) &&
  program.isSourceFileDefaultLibrary(declaration.getSourceFile());

const buildReferenceTarget = (
  context: EntryContext,
  symbol: TypeScript.Symbol | undefined,
  declaration: TypeScript.Declaration | undefined,
): DocTypeReferenceTarget | undefined =>
  symbol && declaration && !context.program.isSourceFileDefaultLibrary(declaration.getSourceFile())
    ? { name: symbol.getName(), filePath: normalizePath(declaration.getSourceFile().fileName) }
    : undefined;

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

  const kept = type.members.filter(
    (member) =>
      !(
        member.kind === "intrinsic" &&
        (member.name === "never" || (optional && member.name === "undefined"))
      ),
  );
  const withoutNarrowing = kept.filter((member) => !isNarrowingUtilityReference(member));
  const members = uniqueDocTypesBy(
    withoutNarrowing.length > 0 ? withoutNarrowing : kept,
    structuralDocTypeFingerprint,
  );
  return unionOrFallback(flattenUnion(createUnionDocType(members)), type);
};

const isNarrowingUtilityReference = (type: DocType): boolean => {
  return type.kind === "reference" && (type.name === "Extract" || type.name === "Exclude");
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
