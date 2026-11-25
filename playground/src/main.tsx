import { StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

import { ArgTable } from "./components/arg-table/ArgTable";
import { buildRelatedIndex } from "./components/doc-type/related-index";
import { examples } from "./docs";
import styles from "./styles.module.css";

function App() {
  const [selectedTitle, setSelectedTitle] = useState<string>(examples[0].title);
  const selectedExample =
    examples.find((example) => example.title === selectedTitle) ?? examples[0];
  const docs = selectedExample.docs;
  const entry = docs.entries[0];
  const related = useMemo(() => buildRelatedIndex(docs.related), [docs]);

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <h1 className={styles.title}>typescript-docgen playground</h1>
      </header>

      <main className={styles.layout}>
        <aside className={styles.sidebar} aria-labelledby="playground-sidebar-title">
          <div className={styles.sidebarTitle} id="playground-sidebar-title">
            Examples
          </div>
          <nav className={styles.nav} aria-label="Doc examples">
            {examples.map(({ title }) => {
              const selected = title === selectedExample.title;
              return (
                <button
                  key={title}
                  type="button"
                  onClick={() => setSelectedTitle(title)}
                  aria-current={selected ? "page" : undefined}
                  className={`${styles.navItem} ${selected ? styles.navItemSelected : ""}`}
                >
                  {title}
                </button>
              );
            })}
          </nav>
        </aside>

        <section
          className={styles.main}
          aria-labelledby={entry ? "playground-entry-title" : undefined}
        >
          {entry ? (
            <>
              <div className={styles.entryHeader}>
                <h2 className={styles.entryTitle} id="playground-entry-title">
                  {entry.name}
                </h2>
                <span className={styles.entryKind}>{entry.kind}</span>
                <span className={styles.entryCount}>{entry.properties.length} props</span>
              </div>

              <div className={styles.card}>
                <ArgTable properties={entry.properties} related={related} />
              </div>

              <details className={styles.json}>
                <summary className={styles.jsonSummary}>Raw JSON</summary>
                <pre className={styles.jsonCode}>{JSON.stringify(docs, null, 2)}</pre>
              </details>
            </>
          ) : (
            <p>No entry was generated for {selectedExample.title}.</p>
          )}
        </section>
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
