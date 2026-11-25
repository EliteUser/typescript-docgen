import type { DocProperty, DocTagValue } from "@synthfall/typescript-docgen";

import type { RelatedIndex } from "../doc-type/related-index";

import { DocTypeView } from "../doc-type/doc-type-view";
import styles from "./arg-table.module.css";

const HEADINGS = ["Name", "Type", "Required", "Default", "Description"];

type ArgTableProps = {
  properties: DocProperty[];
  related: RelatedIndex;
};

export const ArgTable = ({ properties, related }: ArgTableProps) => {
  const rows = [...properties].sort((left, right) => left.name.localeCompare(right.name));

  return (
    <div className={styles.shell}>
      <table className={styles.table}>
        <thead>
          <tr>
            {HEADINGS.map((heading) => (
              <th key={heading} className={styles.heading} scope="col">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name} className={styles.row}>
              <td className={`${styles.cell} ${styles.nameCell}`}>{row.name}</td>
              <td className={`${styles.cell} ${styles.typeCell}`}>
                <code>
                  <DocTypeView type={row.type} related={related} />
                </code>
              </td>
              <td
                className={`${styles.cell} ${row.optional ? styles.optionalCell : styles.requiredCell}`}
              >
                {row.optional ? "No" : "Yes"}
              </td>
              <td className={styles.cell}>{row.defaultValue ?? "-"}</td>
              <td className={styles.cell}>
                <DescriptionCell property={row} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const DescriptionCell = ({ property }: { property: DocProperty }) => {
  const { deprecated } = property.tags;
  return (
    <div className={styles.descriptionStack}>
      {property.description && <p className={styles.descriptionText}>{property.description}</p>}
      {deprecated !== undefined && (
        <div className={styles.descriptionTag}>
          <span className={styles.descriptionTagLabel}>Deprecated</span>
          <span className={styles.descriptionTagBody}>{formatTagValue(deprecated)}</span>
        </div>
      )}
    </div>
  );
};

const formatTagValue = (value: DocTagValue): string => {
  if (value === true || value === null) {
    return "";
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map(formatTagValue).filter(Boolean).join("\n");
  }
  return JSON.stringify(value);
};
