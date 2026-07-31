import type { DocSchema } from "@synthfall/oxc-ts-docgen";

import { getDocs } from "@synthfall/oxc-ts-docgen";

export type PlaygroundExample = {
  id: string;
  typeName: string;
  docs: DocSchema;
};

export const componentCaseExamples: readonly PlaygroundExample[] = getDocs([
  {
    id: "component-flat-props",
    typeName: "FlatProps",
    path: "./examples",
    symbol: "ComponentFlatProps",
  },
  {
    id: "component-polymorphic-props",
    typeName: "PolymorphicProps",
    path: "./examples",
    symbol: "ComponentPolymorphicProps",
  },
  {
    id: "component-input-props",
    typeName: "InputProps",
    path: "./examples",
    symbol: "ComponentInputProps",
  },
  {
    id: "component-text-area-props",
    typeName: "TextAreaProps",
    path: "./examples",
    symbol: "ComponentTextAreaProps",
  },
  {
    id: "component-union-props",
    typeName: "UnionProps",
    path: "./examples",
    symbol: "ComponentUnionProps",
  },
  {
    id: "component-domain-props",
    typeName: "DomainProps",
    path: "./examples",
    symbol: "ComponentDomainProps",
  },
  {
    id: "component-composed-props",
    typeName: "ComposedProps",
    path: "./examples",
    symbol: "ComponentComposedProps",
  },
  {
    id: "component-contract-props",
    typeName: "ContractProps",
    path: "./examples",
    symbol: "ComponentContractProps",
  },
] as const);
