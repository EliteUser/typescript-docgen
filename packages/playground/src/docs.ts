import { getDocs } from "@synthfall/typescript-docgen";

/**
 * One batch `getDocs()` call; each result keeps its target's extra `title` metadata.
 */
export const examples = getDocs([
  {
    title: "FlatProps",
    path: "./examples",
    symbol: "ComponentFlatProps",
  },
  {
    title: "PolymorphicProps",
    path: "./examples",
    symbol: "ComponentPolymorphicProps",
  },
  {
    title: "InputProps",
    path: "./examples",
    symbol: "ComponentInputProps",
  },
  {
    title: "TextAreaProps",
    path: "./examples",
    symbol: "ComponentTextAreaProps",
  },
  {
    title: "UnionProps",
    path: "./examples",
    symbol: "ComponentUnionProps",
  },
  {
    title: "GenericUnionProps",
    path: "./examples",
    symbol: "GenericUnionProps",
  },
  {
    title: "DomainProps",
    path: "./examples",
    symbol: "ComponentDomainProps",
  },
  {
    title: "ComposedProps",
    path: "./examples",
    symbol: "ComponentComposedProps",
  },
  {
    title: "ContractProps",
    path: "./examples",
    symbol: "ComponentContractProps",
  },
]);
