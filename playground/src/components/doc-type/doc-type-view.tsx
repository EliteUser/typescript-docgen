import type { DocEntry, DocType } from "@synthfall/typescript-docgen";
import type { ReactNode } from "react";

import { Fragment, useId, useState } from "react";

import type { RelatedIndex } from "./related-index";

import { ArgTable } from "../arg-table/ArgTable";
import { formatDocType, needsArrayWrapper } from "./doc-type-format";
import styles from "./doc-type-view.module.css";
import { findRelatedEntry } from "./related-index";

type DocTypeViewProps = {
  type: DocType;
  related: RelatedIndex;
};

/**
 * Renders a type with its related references and inline objects as popover links.
 */
export const DocTypeView = ({ type, related }: DocTypeViewProps): ReactNode => {
  const view = (child: DocType) => <DocTypeView type={child} related={related} />;
  const list = (children: DocType[], separator: string) =>
    children.map((child, index) => (
      <Fragment key={index}>
        {index > 0 && separator}
        {view(child)}
      </Fragment>
    ));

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
          {type.parameters.map((param, index) => (
            <Fragment key={index}>
              {index > 0 && ", "}
              {param.rest && "..."}
              {param.name}
              {param.optional && "?"}: {view(param.type)}
            </Fragment>
          ))}
          ) =&gt; {view(type.returnType)}
        </>
      );
    case "object":
      return type.properties.length > 0 ? (
        <TypeLink
          label="{ ... }"
          entry={{ name: "{ ... }", kind: "object", type, properties: type.properties }}
          related={related}
        />
      ) : (
        "{}"
      );
    default:
      return formatDocType(type);
  }
};

type TypeLinkProps = {
  label: string;
  entry: Pick<DocEntry, "name" | "properties" | "type"> & {
    kind: string;
    description?: string;
  };
  related: RelatedIndex;
};

/**
 * A native popover: the browser handles nesting, outside clicks, Escape, and focus return. The
 * content renders only while open because recursive types would otherwise never stop rendering.
 */
const TypeLink = ({ label, entry, related }: TypeLinkProps) => {
  const id = useId();
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" className={styles.link} popoverTarget={id}>
        {label}
      </button>
      <div
        id={id}
        popover="auto"
        role="dialog"
        aria-label={`Type ${entry.name}`}
        className={styles.popover}
        onBeforeToggle={(event) => {
          // React delivers the event of a nested popover here too.
          if (event.target === event.currentTarget) {
            setOpen(event.newState === "open");
          }
        }}
      >
        {open && (
          <>
            <div className={styles.header}>
              <code className={styles.title}>{entry.name}</code>
              <button
                type="button"
                aria-label="Close"
                className={styles.close}
                popoverTarget={id}
                popoverTargetAction="hide"
              >
                &times;
              </button>
            </div>
            <span className={styles.kind}>{entry.kind}</span>
            {entry.properties.length > 0 ? (
              <ArgTable properties={entry.properties} related={related} />
            ) : (
              <code className={styles.code}>
                <DocTypeView type={entry.type} related={related} />
              </code>
            )}
            {entry.description && <p className={styles.description}>{entry.description}</p>}
          </>
        )}
      </div>
    </>
  );
};
