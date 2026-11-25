import type { ArgTableProps } from "./arg-table.types";

import { DocTypeView } from "../doc-type";
import { ARG_TABLE } from "./arg-table.constants";
import styles from "./arg-table.module.css";
import { DescriptionCell } from "./components";

export const ArgTable = (props: ArgTableProps) => {
  const { properties, related } = props;

  const rows = [...properties].sort((left, right) => left.name.localeCompare(right.name));

  return (
    <div className={styles.shell}>
      <table className={styles.table}>
        <thead>
          <tr>
            {ARG_TABLE.HEADINGS.map((heading) => {
              return (
                <th key={heading} className={styles.heading} scope="col">
                  {heading}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            return (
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
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

ArgTable.displayName = "ArgTable";
