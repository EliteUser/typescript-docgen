import { useId, useState } from "react";

import type { TypeLinkProps } from "./type-link.types";

import { ArgTable } from "../../../arg-table";
import { DocTypeView } from "../../doc-type-view";
import styles from "./type-link.module.css";

/**
 * A native popover: the browser handles nesting, outside clicks, Escape, and focus return. The
 * content renders only while open because recursive types would otherwise never stop rendering.
 */
export const TypeLink = (props: TypeLinkProps) => {
  const { label, entry, related } = props;

  const id = useId();

  const [isOpen, setIsOpen] = useState(false);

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
          /* React delivers the event of a nested popover here too. */
          if (event.target === event.currentTarget) {
            setIsOpen(event.newState === "open");
          }
        }}
      >
        {isOpen && (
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

TypeLink.displayName = "TypeLink";
