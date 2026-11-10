# Challenge Review

Reviewed and implemented on 2026-09-27 in **Implement** mode. This report retains the original finding IDs and pre-fix reproductions.

## Verdict and Product Context

The repository has a credible architecture and useful behavioral checks. Keep its core project facade, thin Vite adapter, syntax-only transform, shared schema model, and small native playground. A broad rewrite or additional abstraction layer is not justified.

Six **P2** findings were reproduced and repaired. No P0 or P1 issue was established within this review's coverage. Direct semantic aliases now extract properties, related types retain barrel dependencies, generic transforms respect type shadowing, export lookup follows default visibility, missing relative targets recover on creation, and tsconfig parsing uses TypeScript's JSONC parser.

The product generates JSON-compatible TypeScript metadata for custom documentation UIs. Its users include library authors, Vite application developers, CLI users, and adapter authors. The practical importance of correctness here is an inference from that purpose: a successfully generated but incomplete or stale schema can mislead a documentation UI without an obvious build failure.

The full test suite and local static, performance, build, and packed-consumer release checks pass after implementation. New tests exercise each reproduced defect; they do not imply complete TypeScript syntax or cross-platform coverage.

## System Model, Coverage, Validation, and Limitations

### Revision and state

- Revision: `79c8743cdd7838e22a20daf64ddcb055f51eda78`.
- Initial implementation working tree: only the prior untracked `CHALLENGE_REVIEW.md`; no product edits.
- Instructions: root `AGENTS.md`, supplied repository instructions, and the challenge-review skill.
- The initial review created this canonical report; IDs CR-001 through CR-006 are preserved.
- Environment: Windows, Node `v24.15.0`, Corepack-selected pnpm `12.6.0`.
- Implementation changed the affected core and Vite modules, focused tests, root/package READMEs, architecture docs, and this report. Builds regenerated ignored output. Test fixtures use the system temporary directory.

### System and trust boundaries

The package-root APIs and CLI resolve configuration, parse source, select static or semantic construction, attach related entries, and return schemas. `DocgenProject` owns the reusable resolver, index, cache, dependency tracking, and refresh operation. The Vite scanner identifies compile-time calls; transforms obtain schemas through `TypeRegistry`, serialize them, and register consumers and watch dependencies. The plugin owns lifecycle and HMR invalidation. The playground displays one batch of generated schemas.

Inputs include source text and comments, filesystem/module paths, tsconfig inheritance, and user configuration callbacks. The reviewed code parses source rather than executing it; configured callbacks are executable user configuration. Generated JavaScript crosses a serialization boundary, for which the shared JSON writer escapes script-closing text. Filesystem reads and caches are local build-time state. There is no application database, authentication service, or production API in this repository.

Delivery consists of two published packages, a private playground build, and CI verification/compatibility/performance jobs followed by a Changesets release job on master. Package boundaries, packed-consumer scripts, declared engines, peer ranges, and lockfile importers were inspected. No publishing or external system access occurred.

### Coverage

“Inspected” means the important control flow was traced, not that every line was audited.

| Area                                       | Coverage            | Evidence and limits                                                                                                                                                                                     |
| ------------------------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public API, config, exports, CLI           | Inspected           | `src/index.ts`, `public/api.ts`, `public/config.ts`, `cli.ts`; lifecycle, validation, result shape, error/exit paths.                                                                                   |
| Project state and dependency graphs        | Inspected           | All four `src/project` modules, `graph/dependency-graph.ts`, recorder, cache identity, source/config refresh, recovery edges.                                                                           |
| Parser, module resolver, scanning          | Inspected           | Declaration/export indexes, cached reads, resolver traversal, glob scanning, tsconfig validation; export probes.                                                                                        |
| Static builders and generics               | Partially inspected | Entry dispatch, extraction policy, utilities, heritage, generic substitution, type-builder dispatch and representative conversions. Not every TypeScript syntax variant was independently checked.      |
| Schema assembly and related types          | Inspected           | `schema-build.ts`, related-entry construction, reference annotation, static-reference collection callers; transitive barrel reproduction.                                                               |
| Semantic service and conversion            | Partially inspected | Service host, snapshots, project selection/config parsing, property/type builders, union merge, annotation preservation. Annotation branches and checker edge cases were sampled.                       |
| Shared model and utilities                 | Partially inspected | Traversal, factories, property merge, path/glob handling, filtering, diagnostics and JSDoc; source-location/annotation leaves primarily covered by tests.                                               |
| Vite scanner and target resolution         | Inspected           | Import/scope passes, static options, generic targeting, export checks, import cleanup, shadowing reproduction.                                                                                          |
| Vite transforms, writer and Vue            | Inspected           | Planning/edit application, inline/virtual serialization, source-map generation, SFC block offsets and shared binding allocation. No browser-based Vue inspection.                                       |
| Vite registry, graph and lifecycle         | Inspected           | Consumer registration, watch dependencies, virtual modules, config refresh and HMR; focused hook-level creation probe.                                                                                  |
| Playground                                 | Inspected           | Main state, batch requests, ArgTable, RelatedEntries and type formatter. CSS and example declarations sampled; no visual/accessibility audit.                                                           |
| Tests and performance tooling              | Partially inspected | Full suites executed; project recovery, transform, plugin, policy, architecture and performance tests read selectively. Benchmarks inspected as callers, not run.                                       |
| Build, packaging, release and CI           | Inspected           | All manifests, workspace configuration, bundler configs, both release scripts, CI, Changesets configuration, lint/format configuration. Packed Vite 7/8 consumers passed; CI release jobs were not run. |
| Documentation                              | Inspected           | Root/package READMEs and architecture documents checked against the traced flows.                                                                                                                       |
| Generated, vendored and historical content | Excluded            | Dependency implementations, generated dist code as review targets, lockfile transitive advisory history, generated changelogs and SVG artwork. Fresh dist entries were used for reproductions.          |

### Initial review commands and results

All commands ran from `C:\WebDev\Projects\oxc-ts-docgen`. Script bodies were inspected before execution. No auto-fix, installation, versioning, or publishing command was run.

| Command                                                | Exit | Result / limitation                                                                                                                                                                                                                                                       |
| ------------------------------------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node --version`                                       | 0    | v24.15.0.                                                                                                                                                                                                                                                                 |
| `corepack pnpm --version`                              | 0    | 12.6.0.                                                                                                                                                                                                                                                                   |
| `corepack pnpm test`                                   | 0    | 26 test files, 257 tests passed.                                                                                                                                                                                                                                          |
| `corepack pnpm typecheck`                              | 0    | Production and test TypeScript checks passed; generated build output is ignored.                                                                                                                                                                                          |
| `corepack pnpm lint`                                   | 0    | Passed.                                                                                                                                                                                                                                                                   |
| `corepack pnpm format:check`                           | 0    | Baseline passed.                                                                                                                                                                                                                                                          |
| `corepack pnpm perf:check`                             | 0    | 2 files, 8 budgets passed on this local Node 24 machine; not a substitute for CI's Node 22.18 run.                                                                                                                                                                        |
| `corepack pnpm build`                                  | 0    | Both packages and playground built. Bundler emitted advisory CommonJS/onlyBundle messages; no build failure.                                                                                                                                                              |
| `node --input-type=module` with the stdin script below | 0    | All six diagnostic assertions reproduced against freshly built package entries.                                                                                                                                                                                           |
| Earlier `node --input-type=module` stdin probes        | 0    | Source modules loaded through an in-memory TypeScript transpilation hook; confirmed the same paths. TypeScript reported only `default` for the default-only export and accepted the BOM config. Import-then-export barrel lookup succeeded and was rejected as a finding. |

Implementation checks from the repository root: `corepack pnpm test` (26 files, 270 tests), `corepack pnpm typecheck`, `corepack pnpm lint`, `corepack pnpm format:check`, `corepack pnpm perf:check` (8 budgets), `corepack pnpm build`, and `corepack pnpm release:check` all exited 0. `DOCGEN_VITE_VERSION=7 corepack pnpm release:check` also passed the packed Vite 7 consumer. The first sandboxed release check reached packed-consumer installation but pnpm could not open its store lock outside the workspace; the approved retry exited 0 and reported "Release artifact check passed." `corepack pnpm format` initially failed to save one file due an access error; that file was formatted manually and `format:check` passed. No dependency changes were made, so `security:check` was not run. Node 22 compatibility, opt-in benchmarks, and browser QA remain unrun.

A strict follow-up review of the implementation found and fixed two introduced risks: missing-file candidates had changed the meaning of `resolveImportedTypeDependencies()`, and Vite 8's per-environment `hotUpdate` calls could refresh core repeatedly for one event. The adapter now uses a separate core recovery query, and the Vite 8 hook reuses one event's affected IDs across environments. Regressions cover both contracts and live creation outside the Vite root.

### Reproduction command

At the reviewed pre-fix revision, the following script was passed to `node --input-type=module` through PowerShell's single-quoted here-string: `@'`, the script, then `'@ | node --input-type=module`. Its assertions intentionally confirm the old incorrect behavior. The added regression tests assert corrected outcomes. This original probe used a module-graph stub; implementation validation also used a live Vite dev server.

```js
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";

import {
  DocgenProject,
  resolveConfig,
  generateDocsResultFromSource,
} from "./packages/docgen/dist/index.mjs";
import { docgenPlugin } from "./packages/vite-plugin/dist/index.mjs";

const dir = mkdtempSync(join(tmpdir(), "docgen-review-"));
const write = (name, source) => {
  const file = join(dir, name).replaceAll("\\", "/");
  writeFileSync(file, source);
  return file;
};
const plugins = [];
const makePlugin = (options = {}, command = "serve") => {
  const plugin = docgenPlugin(options);
  plugin.configResolved({ root: dir, command });
  plugins.push({ plugin, command });
  return plugin;
};
const context = { warn() {}, addWatchFile() {} };
let project;
try {
  const configFile = write(
    "tsconfig.json",
    '{"compilerOptions":{"strict":true},"include":["*.ts"]}',
  );
  const indexed =
    'type Registry = { button: { label: string } }; export type Props = Registry["button"];';
  const direct = generateDocsResultFromSource({ source: indexed, typeName: "Props" });
  const wrapped = generateDocsResultFromSource({
    source: indexed.replace('["button"];', '["button"] & {};'),
    typeName: "Props",
  });
  assert.deepEqual(direct.schema.entries[0].properties, []);
  assert.deepEqual(
    wrapped.schema.entries[0].properties.map((p) => p.name),
    ["label"],
  );
  const conditional = generateDocsResultFromSource({
    source: "export type Props = true extends true ? { label: string } : { disabled: boolean };",
    typeName: "Props",
  });
  assert.deepEqual(conditional.schema.entries[0].properties, []);
  console.log(
    "CR-001: direct semantic aliases have empty properties; equivalent intersection has label",
  );

  write("b1.ts", "export interface B { first: string }");
  write("b2.ts", "export interface B { second: number }");
  const barrel = write("barrel.ts", 'export type { B } from "./b1";');
  write("a.ts", 'import type { B } from "./barrel"; export interface A { b: B }');
  const sourceFile = write(
    "root.ts",
    'import type { A } from "./a"; export interface Root { a: A }',
  );
  const config = resolveConfig({ tsconfig: configFile });
  project = new DocgenProject({ config, buildMode: "indexOnly" });
  project.initialize(dir);
  const before = project.getSchemaBuildResult({ sourceFile, typeName: "Root" });
  assert.equal(
    before.dependencyRecords.some((r) => r.filePath === barrel),
    false,
  );
  write("barrel.ts", 'export type { B } from "./b2";');
  assert.deepEqual(project.refreshFile(barrel).affectedKeys, []);
  const after = project.getSchema({ sourceFile, typeName: "Root" });
  assert.equal(before.schema, after);
  assert.deepEqual(
    after.related.find((e) => e.name === "B").properties.map((p) => p.name),
    ["first"],
  );
  project.dispose();
  project = new DocgenProject({ config, buildMode: "indexOnly" });
  project.initialize(dir);
  assert.deepEqual(
    project
      .getSchema({ sourceFile, typeName: "Root" })
      .related.find((e) => e.name === "B")
      .properties.map((p) => p.name),
    ["second"],
  );
  console.log("CR-002: related barrel is absent from dependencies; refresh stays stale");

  const shadowCode =
    'import {getDocs} from "@synthfall/oxc-ts-docgen"; import type { B } from "./b1"; function demo() { type B = { local: number }; return getDocs<B>(); }';
  const consumer = write("consumer.ts", shadowCode);
  const shadowPlugin = makePlugin({}, "build");
  shadowPlugin.buildStart.call(context);
  const transformed = shadowPlugin.transform.call(context, shadowCode, consumer);
  assert.equal(transformed.code.includes("first"), true);
  console.log("CR-003: build transforms locally shadowed B to the imported B schema");

  write("default.ts", "export default interface Props { onlyDefault: string }");
  write("star.ts", 'export * from "./default";');
  for (const [specifier, importedName] of [
    ["./default", "Props"],
    ["./star", "default"],
  ]) {
    assert.equal(
      project.resolveImportedTypeSource({ specifier, importedName, fromFile: consumer }).typeName,
      "Props",
    );
  }
  console.log("CR-004: named lookup of default-only declaration and star default both resolve");

  const missingCode =
    'import {getDocs} from "@synthfall/oxc-ts-docgen"; export const docs = getDocs({path:"./missing",symbol:"Props"});';
  const missingConsumer = write("missing-consumer.ts", missingCode);
  const missingPlugin = makePlugin();
  missingPlugin.buildStart.call(context);
  const watches = [];
  assert.equal(
    missingPlugin.transform.call(
      {
        warn() {},
        addWatchFile(file) {
          watches.push(file);
        },
      },
      missingCode,
      missingConsumer,
    ),
    null,
  );
  const added = write("missing.ts", "export interface Props { created: string }");
  let invalidations = 0;
  missingPlugin.handleHotUpdate({
    file: added,
    modules: [],
    timestamp: Date.now(),
    server: {
      moduleGraph: {
        getModuleById: () => ({ id: missingConsumer }),
        invalidateModule: () => invalidations++,
      },
    },
  });
  assert.deepEqual(watches, []);
  assert.equal(invalidations, 0);
  console.log("CR-005: missing object target registers no watch; creation invalidates no consumer");

  const bomConfig = write(
    "bom.json",
    '\ufeff{"compilerOptions":{"strict":true},"include":["*.ts"]}',
  );
  const bomPlugin = makePlugin({ tsconfig: bomConfig }, "build");
  assert.throws(() => bomPlugin.buildStart.call(context), /tsconfig-invalid/);
  console.log("CR-006: UTF-8 BOM tsconfig fails buildStart");
} finally {
  project?.dispose();
  for (const { plugin, command } of plugins) {
    if (command === "build") plugin.buildEnd();
    else
      plugin.configureServer({
        httpServer: {
          once(_event, close) {
            close();
          },
        },
      });
  }
  const child = relative(resolve(tmpdir()), resolve(dir));
  assert(child && !child.startsWith("..") && !isAbsolute(child) && dir.includes("docgen-review-"));
  rmSync(dir, { recursive: true, force: true });
}
```

This is the **pre-fix** reproduction. The command printed one confirmation for each CR ID and exited 0 at the reviewed revision. Its assertions intentionally expect the defects and should now fail against the repaired packages. It leaves no fixture or additional review artifact in the repository.

## Prioritized Evidence-Backed Findings

### CR-001 - Direct indexed-access and conditional aliases skip semantic property extraction

- **Category:** Defect.
- **Priority:** P2.
- **Confidence:** High; reproduced through the built public API.
- **Area:** Static/semantic dispatch.
- **Status:** Implemented.
- **Observation and evidence:** `builders/property-extraction-policy.ts:54` does not select direct indexed-access or conditional aliases for extraction; `shouldRequireAliasSemanticFallback` at line 79 also omits those root cases. `entry-builder.ts:131` therefore leaves their property list empty. The nested extractor already recognizes these as semantic boundaries at `property-extractor.ts:301`.
- **Trigger and safeguards:** `type Registry = { button: { label: string } }; type Props = Registry["button"]` produces no properties or diagnostics in default hybrid mode. Adding `& {}` produces `label`. A concrete conditional alias also produces no properties. The controller's fallback guard only helps after the static builder requests fallback.
- **Consequence:** Equivalent supported type expressions produce different documentation; the direct form can ship an empty table as a successful result.
- **Recommended change:** Route direct object-like semantic boundaries through the existing fallback path. Reuse the existing boundary classification rather than adding a third independent syntax list.
- **Behavior to preserve or correct:** Correct property extraction for resolvable object aliases; preserve static mode's display representation and intentional handling of scalar aliases. Do not treat every scalar conditional/indexed-access result as a failed object schema.
- **Reuse decision:** Existing extraction policy and semantic entry builder; no dependency or public API addition.
- **Implementation slices:** First add public API cases for direct indexed access and a concrete conditional. Then reconcile root/nested classification, retaining explicit scalar/static cases.
- **Acceptance criteria:** The indexed example and its equivalent intersection both contain `label`; the concrete conditional contains its selected branch property. Existing fallback, filtering, opaque/scalar, and static-mode cases remain valid. Run focused policy/API tests, full tests, quality checks and performance budgets.
- **Validation:** Verified. Public API regressions for direct indexed access, a concrete conditional, and a scalar indexed alias pass; the full suite, quality checks, performance budgets, build, and packed-consumer check pass.
- **Implementation outcome:** `shouldExtractAliasProperties` now reuses `isSemanticObjectBoundary` in hybrid mode, so the existing extractor requests semantic fallback for direct boundary aliases. Static mode retains its prior display behavior.

### CR-002 - Related-entry resolution loses intermediate barrel dependencies

- **Category:** Both.
- **Priority:** P2.
- **Confidence:** High; reproduced through public project refresh/cache behavior.
- **Area:** Build dependency ownership and related schemas.
- **Status:** Implemented.
- **Observation and evidence:** `related-entry-builder.ts:210` enables resolver traces for primary entries, while line 212 annotates related entries with the default `recordResolverTraces = false` from `reference-annotation.ts:63`. Completed-entry traversal in `graph/schema-build-dependency-recorder.ts:31` and line 121 records visible targets but cannot recover the intermediate route. `schema-build.ts:69` separately scans static references only for the primary declaration.
- **Trigger and safeguards:** With indexOnly startup, request `Root -> A -> barrel -> B`, where A and B appear in `related`. Change the barrel from exporting B in b1 to B in b2. The dependency records omit the barrel; `refreshFile(barrel)` returns no affected keys, and the cached schema retains B's `first` property. A fresh project contains `second`. Recovery graphs and transitive closure cannot follow an edge that was never recorded.
- **Consequence:** Core cache results and downstream Vite documentation stay stale until another invalidation or restart.
- **Recommended change:** Capture each traversed source while resolving every entry in a schema build, including related entries. Use the existing build-scoped recorder and retain source-route facts even if later output filtering or annotation removes the reference.
- **Simplification benefit:** Move dependency knowledge toward one resolution-time owner. Remove trace-enable plumbing and redundant dependency-discovery walks only as equivalent records are supplied at their originating operations. Keep output annotation itself where needed.
- **Behavior to preserve or correct:** Preserve the public dependency-record kinds/meaning, schema JSON shape, lazy startup, cache identity for unaffected entries, and existing removal/recovery behavior.
- **Reuse decision:** Existing recorder and dependency index; no adapter-side graph reconstruction or second cache.
- **Implementation slices:** Add the transitive barrel regression; record related resolution traces as a bounded repair; then move remaining discovery to construction/resolution sites and remove redundant discovery passes with record-level contract coverage.
- **Acceptance criteria:** Barrel is watched/tracked; its edit rebuilds Root and changes related B to `second`; unrelated cached schemas retain identity. Include barrel deletion/restoration and a plugin invalidation check. Run project/registry tests, full tests, quality checks and performance budgets.
- **Validation:** Verified. The project regression covers barrel switching, deletion, restoration, and unrelated cache identity. A plugin hook regression confirms the barrel watch and consumer invalidation. Full suite and performance budgets pass.
- **Implementation outcome:** Related candidate resolution and related-reference annotation now pass route facts to the build-scoped recorder. The existing static-reference pass remains because it records references filtered from output; removing it without equivalent construction-time facts would weaken dependency coverage.

### CR-003 - Generic call targets ignore type-name shadowing

- **Category:** Defect.
- **Priority:** P2.
- **Confidence:** High; reproduced through the built plugin in build mode.
- **Area:** Scanner-to-transform target identity.
- **Status:** Implemented.
- **Observation and evidence:** `scanner/get-docs-call-scanner.ts:120` builds one module-wide `typeImports` map. Scope checks at line 181 validate the getDocs callee, but the generic target is subsequently looked up by name in `registry/type-source-resolver.ts:160`. `transform.ts:437` has no per-call type binding information.
- **Trigger and safeguards:** Import B from a file containing `first`; inside a function declare `type B = { local: number }` and call `getDocs<B>()`. Build mode replaces the call with the imported B schema. Callee shadowing tests and exact-name syntax checks do not validate the target type's lexical identity.
- **Consequence:** Successful compilation documents a different type than the one named at the call site.
- **Recommended change:** Have the authoritative scanner classify the generic target at the call's lexical scope. Resolve supported module-level declarations/imports explicitly; if a local type declaration or type parameter is unsupported, report it as unresolved instead of falling through to the outer name.
- **Behavior to preserve or correct:** Retain syntax-only transforms and existing import aliases, module-local named types, and getDocs callee shadowing behavior. Full nested-declaration generation is not required for the bounded repair.
- **Reuse decision:** Extend the existing scanner pass with the necessary TypeScript scope information; do not add a checker to Vite transforms.
- **Implementation slices:** Add a real transform-boundary regression, carry per-call target identity/rejection to planning, and cover a type parameter shadow as a related case.
- **Acceptance criteria:** The example never emits the imported B schema; unsupported nested targets remain diagnosable in development and fail builds. Unshadowed aliases still compile in both output modes. Run transform tests, full tests, quality checks and performance budgets.
- **Validation:** Verified. Transform regressions cover a nested alias, a type parameter, an unshadowed import, and strict build failure; the full suite and performance budgets pass.
- **Implementation outcome:** The OXC scope tracker classifies each generic call's type binding. Planning leaves nested bindings unresolved instead of selecting the module-wide import of the same name.

### CR-004 - Default-only declarations leak into named and star exports

- **Category:** Defect.
- **Priority:** P2.
- **Confidence:** High; public resolver reproduction, checked against installed TypeScript's export table.
- **Area:** Parsed export index and exported-symbol traversal.
- **Status:** Implemented.
- **Observation and evidence:** `resolver/parser.ts:154` marks a named default interface as `exported: true`. Name-based fast paths at `resolver/resolver.ts:162` and line 407 interpret that flag as a named export. The star traversal at line 370 also accepts requests for `default`.
- **Trigger and safeguards:** For `export default interface Props {}`, resolving named `Props` succeeds even though TypeScript lists only `default`. A barrel with `export * from "./default"` also incorrectly resolves `default`. Explicit default resolution is supported and succeeds; the problem is treating it as visible through other export forms.
- **Consequence:** Imported/object/batch targets can compile symbols that the requested module does not export. Object targets are valid application code, so a consumer typecheck cannot validate their string-valued symbol automatically.
- **Recommended change:** Separate declaration visibility from named export identity in the existing parser index. Resolve imports through the module's actual export names; never traverse star exports for a default request.
- **Behavior to preserve or correct:** Preserve direct default imports, explicit default re-exports, named exports and aliases, private-symbol rejection, and traversal dependencies.
- **Reuse decision:** Existing export maps and default-export metadata; avoid another independent export representation.
- **Implementation slices:** Add table-driven core cases for default/named/star visibility, fix the index/fast paths, then add one object-target transform regression.
- **Acceptance criteria:** Both invalid lookups return unresolved and fail production transforms; direct default and explicit re-export controls continue to succeed. Run resolver/transform tests, full tests and quality checks.
- **Validation:** Verified. Core resolution rejects the two invalid lookups and accepts direct default; object-target production transforms fail for invalid names. Existing explicit re-export tests and the full suite pass.
- **Implementation outcome:** The parser keeps default-only declarations out of the named-export fast path, and star traversal skips `default`.

### CR-005 - A previously absent object-target module cannot trigger consumer recovery

- **Category:** Defect.
- **Priority:** P2.
- **Confidence:** High; the pre-fix probe established missing dependency edges, and a post-fix live Vite test exercised add/delete events.
- **Area:** Unresolved target dependencies and Vite creation events.
- **Status:** Implemented.
- **Observation and evidence:** `registry/type-source-resolver.ts:144` returns `moduleUnresolved` with `deps: []`. `transform.ts:530` requests unchanged-output watching only for an existing module with a missing export, and line 374 returns null when there are no edits/watch dependencies. `TypeRegistry.invalidateFile` at line 60 cannot associate a newly created target with the consumer.
- **Trigger and safeguards:** Transform `getDocs({ path: "./missing", symbol: "Props" })` while missing.ts does not exist. The plugin registers no watch files. Create missing.ts and feed it to the HMR hook: no consumer is invalidated. A forced fresh transform succeeds. Registration of the consumer alone supports configuration-wide refresh but does not provide a source dependency.
- **Consequence:** Developers may need to edit the consumer or restart/reload manually after creating the requested module. Object targets have no ordinary runtime import that could provide an alternative Vite dependency edge.
- **Recommended change:** Keep unresolved module requests recoverable through core-owned resolution information. Expose/retain relevant missing candidates or resolution directories without duplicating module-resolution policy in the adapter, and connect their creation to consumer invalidation. Inspect the installed resolver's missing-dependency capability before choosing the smallest representation.
- **Behavior to preserve or correct:** Preserve unresolved calls and warnings in development, strict production failure, and existing missing-export/config recovery. Do not broadly rebuild every consumer for every file change.
- **Reuse decision:** Existing project dependency/recovery ownership and Vite consumer graph; use resolver-produced information where available rather than guessing extensions in the adapter.
- **Implementation slices:** Add an object-target creation regression; establish core recovery information; register watchers/consumer edges; verify actual add/delete events in a live Vite integration.
- **Acceptance criteria:** Creating the file causes the requesting module to retransform automatically and produce Props without editing the consumer. Cover a relative file and directory index; existing missing-export cases remain valid. Run registry/plugin tests, full tests, quality checks and performance budgets.
- **Validation:** Verified for relative file and directory-index targets on the local Vite 8 dev server, including a target outside the Vite root. Transform coverage also tracks index files in directory names with suffixes such as `.js` and `.v2`. Live tests cover creation, transformed output, and deletion recovery; a hook regression checks one core refresh across Vite 8 environments. Full suite, performance budgets, and packed Vite 7/8 consumers pass. Vite 7 live HMR and Node 22 CI environments were not run locally.
- **Implementation outcome:** The installed resolver exposes no missing-path list, so core derives candidate paths from its configured extensions and extension aliases through a separate recovery query. `resolveImportedTypeDependencies()` retains its resolved-file meaning. The adapter registers exact candidate-to-consumer edges, watches the nearest existing parent directories without sending nonexistent files through Vite import analysis, and uses Vite 8 `hotUpdate` for creation/deletion while retaining Vite 7 `handleHotUpdate`. Per-event affected IDs are shared across Vite 8 environments.

### CR-006 - Custom tsconfig parsing rejects valid BOM-prefixed files

- **Category:** Both.
- **Priority:** P2.
- **Confidence:** High; reproduced a built-plugin buildStart failure and confirmed TypeScript accepts the file.
- **Area:** Configuration parsing and diagnostics.
- **Status:** Implemented.
- **Observation and evidence:** `resolver/module-resolver.ts:158` strips comments/trailing commas and calls JSON.parse on raw UTF-8 text. The custom parser at lines 261 onward does not handle a BOM. `semantic/semantic-service.ts:230` already uses `ts.readConfigFile`. The two implementations disagree.
- **Trigger and safeguards:** A valid tsconfig beginning with U+FEFF causes `tsconfig-invalid`; plugin buildStart throws at `plugin.ts:89`. TypeScript readConfigFile reports no parse error. Resolver fallback does not remove the diagnostic, so it cannot rescue the build.
- **Consequence:** A supported build can fail solely because of the tsconfig's text encoding marker.
- **Recommended change:** Reuse TypeScript config text parsing through a focused internal semantic/config boundary, preserving current diagnostic formatting and missing-file checks. Remove the hand-written comment/trailing-comma scanner. Share only the parsing rule that has two current consumers; keep file enumeration and module resolution in their existing owners.
- **Simplification benefit:** Deletes two manual text-scanning routines and their coordination helper, reducing competing definitions of valid tsconfig syntax.
- **Behavior to preserve or correct:** Accept BOM, comments and trailing commas; continue reporting malformed JSON and unsupported settings with file context. Preserve tracked extended configs and config refresh. Keep TypeScript imports behind the existing semantic boundary; do not weaken architecture tests to permit arbitrary checker use.
- **Reuse decision:** TypeScript is already a runtime dependency and its parser is already used locally. No new package, dependency claim, or external adoption decision is needed.
- **Implementation slices:** Add BOM and existing JSONC/malformed controls; factor the narrow existing parsing capability; replace the custom parser; recheck startup cost and diagnostics.
- **Acceptance criteria:** The BOM fixture passes buildStart without tsconfig-invalid; malformed fixtures still fail clearly; comments/trailing commas and extended-config refresh remain supported. Run resolver/plugin tests, full tests, quality checks, performance budgets and package build.
- **Validation:** Verified. BOM build-start regression and existing malformed/JSONC/config-refresh tests pass. Eight performance budgets, build, and packed-consumer release check pass locally.
- **Implementation outcome:** A focused internal TypeScript config parser is shared by resolver validation and semantic configuration. The hand-written comment and trailing-comma scanners were deleted.

## Target Design and Behavior Changes

Preserve the existing package topology. The corrections belong within current owners:

1. Static extraction policy decides whether the root or a nested type needs semantic evaluation. Equivalent expressions should not choose different property-extraction behavior accidentally.
2. One schema-build recorder receives dependency facts during resolution/construction for both primary and related entries. Annotation enriches output; it should not determine whether an intermediate resolution route gets watched.
3. The Vite scanner supplies per-call binding information. Transform planning consumes that result instead of reconstructing identity from a global name map.
4. The parser's export index distinguishes declarations from actual exported names. Core traversal applies named/default/star rules consistently.
5. Core retains unresolved module recovery information; Vite only maps it to consumer relationships and actual watcher events.
6. The existing TypeScript-backed configuration boundary owns tsconfig text parsing. Module resolution consumes its result without introducing checker APIs into the adapter.

Intentional changes are limited to the six faulty behaviors. The implementation preserves DocSchema's JSON shape, public exports, DocgenProjectBuildResult's canonical shape, supported startup modes, static display behavior, filtering semantics, and Vite 7/8 package compatibility. It adds no changeset, compatibility alias, public subpath, generic framework, dependency, or UI redesign.

Keep the existing recursive builder callbacks where they break actual construction cycles. Keep ConsumerGraph adapter-local rather than widening core exports just to reuse a graph helper. No deletion recommendation is based only on a failed text search.

## Dependency-Aware Implementation Roadmap and Outcomes

All six findings are **Implemented** and locally verified at their acceptance boundaries. The static-reference discovery pass remains intentionally because it covers filtered source references that are not otherwise recorded during construction.

| Phase | Finding IDs    | Intended outcome                                           | Prerequisites                                  | Work status | Validation / outcome                                                                                                                                    |
| ----- | -------------- | ---------------------------------------------------------- | ---------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | CR-001         | Direct semantic aliases generate properties.               | None.                                          | Implemented | Public API regressions and full suite pass.                                                                                                             |
| 2     | CR-002         | Related barrel routes invalidate roots.                    | None.                                          | Implemented | Cache, deletion/restoration, identity, and plugin invalidation regressions pass.                                                                        |
| 3     | CR-003, CR-004 | Generic calls use lexical targets and actual export names. | Independent.                                   | Implemented | Transform and core resolver regressions pass.                                                                                                           |
| 4     | CR-005         | Missing relative modules recover on creation.              | Core candidate paths and Vite 8 creation hook. | Implemented | Live Vite 8 add/delete and directory-index test passes.                                                                                                 |
| 5     | CR-006         | Valid BOM/JSONC configs share TypeScript parsing.          | None.                                          | Implemented | BOM, malformed, refresh, and performance tests pass.                                                                                                    |
| 6     | CR-001–CR-006  | Verify integration and synchronize docs.                   | Repairs above.                                 | Implemented | Full tests, typecheck, lint, format check, performance, build, and packed Vite 7/8 release checks pass; Node 22 and Vite 7 live HMR remain CI coverage. |

There is no data migration or operational rollout step. Each repair is bounded by the affected owner and regression tests. This report and the architecture documentation now record the actual outcomes. Changesets and publishing remain outside this request.

## Open Questions and Unverified Risks

- **Dependency completeness beyond the reproduced barrel:** Filtered inherited properties, semantic-only dependencies, and related entries with distinct tsconfigs were not independently reproduced here. The retained static-reference pass protects filtered references. A future consolidation should first prove equivalent record coverage for these cases.
- **Unresolved non-relative module candidates:** The installed resolver's result has no missing-candidate field. This repair covers relative extension and directory-index requests. A missing tsconfig alias or package path still has no exact creation candidate; determine resolver policy and a realistic recovery contract before extending it.
- **Nested generic targets:** The bounded CR-003 repair should reject unsupported lexical targets safely. Full generation for nested aliases/type parameters would be a separate scope decision, not a prerequisite.
- **Semantic display contracts:** CR-001 must distinguish object-valued aliases from scalar aliases whose structured display is intentional. Avoid routing every semantic-looking expression into an object-only success requirement.
- **Compatibility and security validation:** Packed installation passed locally with Vite 7 and 8 consumers. Node 22.13 and live Vite 7 HMR were not exercised locally. No dependency changed, registry advisories and release credentials were not checked, and no external CI result was inspected.
- **Performance portability:** Local budgets passed on Node 24/Windows. CI's Node 22.18/Linux environment still needs its own measurements after changes, particularly if CR-006 loads TypeScript earlier.
- **Coverage boundaries:** This is a repository-wide architectural and defect review with sampled leaf conversions, not a complete TypeScript semantics conformance suite, browser accessibility audit, or specialist supply-chain assessment.
