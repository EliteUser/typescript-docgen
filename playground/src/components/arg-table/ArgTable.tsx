import type { DocProperty } from "@synthfall/oxc-ts-docgen";

import type { ArgDescriptionTag, ArgRow } from "./arg-table-model";

import { formatDocType } from "../doc-type/doc-type-format";
import { toRows } from "./arg-table-model";
import styles from "./arg-table.module.css";

type ArgTableProps = {
  properties: DocProperty[];
};

export const ArgTable = ({ properties }: ArgTableProps) => {
  const rows = toRows(properties).sort((left, right) => left.name.localeCompare(right.name));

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
                <code>{formatDocType(row.docType)}</code>
              </td>
              <td
                className={`${styles.cell} ${row.required ? styles.requiredCell : styles.optionalCell}`}
              >
                {row.required ? "Yes" : "No"}
              </td>
              <td className={styles.cell}>{row.defaultValue}</td>
              <td className={styles.cell}>
                <DescriptionCell row={row} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const DescriptionCell = ({ row }: { row: ArgRow }) => {
  if (!row.description && row.descriptionTags.length === 0) {
    return null;
  }

  return (
    <div className={styles.descriptionStack}>
      {row.description ? <p className={styles.descriptionText}>{row.description}</p> : null}
      {row.descriptionTags.map((tag) => (
        <DescriptionTagBlock key={tag.label} tag={tag} />
      ))}
    </div>
  );
};

const DescriptionTagBlock = ({ tag }: { tag: ArgDescriptionTag }) => {
  return (
    <div className={styles.descriptionTag}>
      <span className={styles.descriptionTagLabel}>{tag.label}</span>
      {tag.value ? <span className={styles.descriptionTagBody}>{tag.value}</span> : null}
    </div>
  );
};
