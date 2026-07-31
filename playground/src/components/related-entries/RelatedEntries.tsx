import type { DocEntry } from "@synthfall/oxc-ts-docgen";

import { ArgTable } from "../arg-table/ArgTable";
import styles from "./related-entries.module.css";

export const RelatedEntries = ({ entries = [] }: { entries?: DocEntry[] }) => {
  if (entries.length === 0) {
    return null;
  }

  return (
    <section className={styles.section} aria-labelledby="related-entries-title">
      <h3 className={styles.title} id="related-entries-title">
        Related entries
      </h3>
      {entries.map((entry) => (
        <details className={styles.entry} key={`${entry.source.filePath}:${entry.name}`}>
          <summary className={styles.summary}>
            <code>{entry.name}</code>
            <span className={styles.kind}>{entry.kind}</span>
          </summary>
          <ArgTable properties={entry.properties} />
        </details>
      ))}
    </section>
  );
};
