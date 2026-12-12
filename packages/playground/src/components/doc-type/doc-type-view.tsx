import type { DocType } from "@synthfall/typescript-docgen";
import type { ReactNode } from "react";

import { Fragment } from "react";

import type { DocTypeViewProps } from "./doc-type-view.types";

import { TypeLink } from "./components";
import { formatDocType, needsArrayWrapper } from "./doc-type-format";
import { findRelatedEntry } from "./related-index";

/**
 * Renders a type with its related references and inline objects as popover links.
 */
export const DocTypeView = (props: DocTypeViewProps): ReactNode => {
  const { type, related } = props;

  const view = (child: DocType) => {
    return <DocTypeView type={child} related={related} />;
  };

  const list = (children: DocType[], separator: string) => {
    return children.map((child, index) => {
      return (
        <Fragment key={index}>
          {index > 0 && separator}
          {view(child)}
        </Fragment>
      );
    });
  };

  switch (type.kind) {
    case "reference": {
      const entry = findRelatedEntry(type, related);

      return (
        <>
          {entry ? <TypeLink label={type.name} entry={entry} related={related} /> : type.name}
          {type.typeArguments?.length ? <>&lt;{list(type.typeArguments, ", ")}&gt;</> : null}
        </>
      );
    }
    case "union":
      return list(type.members, " | ");
    case "intersection":
      return list(type.members, " & ");
    case "array":
      return needsArrayWrapper(type.elementType) ? (
        <>Array&lt;{view(type.elementType)}&gt;</>
      ) : (
        <>{view(type.elementType)}[]</>
      );
    case "tuple":
      return <>[{list(type.elements, ", ")}]</>;
    case "function":
      return (
        <>
          (
          {type.parameters.map((param, index) => {
            return (
              <Fragment key={index}>
                {index > 0 && ", "}
                {param.rest && "..."}
                {param.name}
                {param.optional && "?"}: {view(param.type)}
              </Fragment>
            );
          })}
          ) =&gt; {view(type.returnType)}
        </>
      );
    case "object":
      return type.properties.length > 0 ? (
        <TypeLink
          label="{ ... }"
          entry={{
            name: "{ ... }",
            kind: "object",
            type,
            properties: type.properties,
          }}
          related={related}
        />
      ) : (
        "{}"
      );
    default:
      return formatDocType(type);
  }
};

DocTypeView.displayName = "DocTypeView";
