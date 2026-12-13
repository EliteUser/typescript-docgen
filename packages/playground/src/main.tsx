import { Fragment, StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

import { ArgTable } from "./components/arg-table";
import { buildRelatedIndex, DocTypeView } from "./components/doc-type";
import { examples } from "./docs";
import styles from "./styles.module.css";

const App = () => {
  const [selectedTitle, setSelectedTitle] = useState<string>(examples[0].title);
  const [branch, setBranch] = useState(0);
  const selectedExample =
    examples.find((example) => example.title === selectedTitle) ?? examples[0];
  const docs = selectedExample.docs;
  const entry = docs.entries[0];
  const related = useMemo(() => buildRelatedIndex(docs.related), [docs]);
  const members = entry?.type.kind === "union" ? entry.type.members : [];
  const variants = members.flatMap((member) => {
    if (member.kind !== "reference" || !member.target) {
      return [];
    }
    const { name, filePath } = member.target;
    const target = docs.related?.find(
      (item) => item.name === name && item.source.filePath === filePath,
    );
    return target?.properties.length && target.kind !== "enum" ? [target] : [];
  });
  const choices =
    variants.length === members.length && variants.length > 1 ? [entry, ...variants] : [];
  const active = choices[branch] ?? entry;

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
              const isSelected = title === selectedExample.title;

              return (
                <button
                  key={title}
                  type="button"
                  onClick={() => {
                    setSelectedTitle(title);
                    setBranch(0);
                  }}
                  aria-current={isSelected ? "page" : undefined}
                  className={`${styles.navItem} ${isSelected ? styles.navItemSelected : ""}`}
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
                  {entry.typeParameters.length > 0 && (
                    <>
                      &lt;
                      {entry.typeParameters.map((param, index) => (
                        <Fragment key={param.name}>
                          {index > 0 && ", "}
                          {param.name}
                          {param.constraint && (
                            <>
                              {" "}
                              extends <DocTypeView type={param.constraint} related={related} />
                            </>
                          )}
                          {param.default && (
                            <>
                              {" "}
                              = <DocTypeView type={param.default} related={related} />
                            </>
                          )}
                        </Fragment>
                      ))}
                      &gt;
                    </>
                  )}
                </h2>
                <span className={styles.entryKind}>{entry.kind}</span>
                <span className={styles.entryCount}>{active.properties.length} props</span>
              </div>

              {choices.length > 0 && (
                <div className={styles.variants} role="group" aria-label="Union variants">
                  {choices.map((choice, index) => (
                    <button
                      type="button"
                      key={index}
                      aria-pressed={choice === active}
                      className={`${styles.navItem} ${choice === active ? styles.navItemSelected : ""}`}
                      onClick={() => setBranch(index)}
                    >
                      {index === 0 ? "All properties" : choice.name}
                    </button>
                  ))}
                </div>
              )}
              <div className={styles.card}>
                <ArgTable key={branch} properties={active.properties} related={related} />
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
};

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
