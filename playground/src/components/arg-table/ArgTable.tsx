import type { DocProperty, DocTagValue } from "@synthfall/oxc-ts-docgen";

import { formatDocType } from "../doc-type/doc-type-format";
import styles from "./arg-table.module.css";

type ArgTableProps = {
  properties: DocProperty[];
};

export const ArgTable = ({ properties }: ArgTableProps) => {
  const rows = [...properties].sort((left, right) => left.name.localeCompare(right.name));

  return (
    <div className={styles.shell}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th className={styles.heading} scope="col">
              Name
            </th>
            <th className={styles.heading} scope="col">
              Type
            </th>
            <th className={styles.heading} scope="col">
              Required
            </th>
            <th className={styles.heading} scope="col">
              Default
            </th>
            <th className={styles.heading} scope="col">
              Description
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name} className={styles.row}>
              <td className={`${styles.cell} ${styles.nameCell}`}>{row.name}</td>
              <td className={`${styles.cell} ${styles.typeCell}`}>
                <code>{formatDocType(row.type)}</code>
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
  const deprecated = property.tags.deprecated;
  const deprecatedLabel = deprecated === undefined ? undefined : formatTagValue(deprecated);
  if (!property.description && deprecated === undefined) {
    return null;
  }

  return (
    <div className={styles.descriptionStack}>
      {property.description ? (
        <p className={styles.descriptionText}>{property.description}</p>
      ) : null}
      {deprecated !== undefined ? (
        <div className={styles.descriptionTag}>
          <span className={styles.descriptionTagLabel}>Deprecated</span>
          {deprecatedLabel ? (
            <span className={styles.descriptionTagBody}>{deprecatedLabel}</span>
          ) : null}
        </div>
      ) : null}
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
