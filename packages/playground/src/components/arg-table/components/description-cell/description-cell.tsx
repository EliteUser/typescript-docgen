import type { DescriptionCellProps } from "./description-cell.types";

import styles from "./description-cell.module.css";
import { formatTagValue } from "./description-cell.utils";

export const DescriptionCell = (props: DescriptionCellProps) => {
  const { property } = props;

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

DescriptionCell.displayName = "DescriptionCell";
