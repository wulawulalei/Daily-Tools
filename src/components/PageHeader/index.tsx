import type { ReactNode } from 'react';
import styles from './index.module.less';

type PageHeaderProps = {
  index: string;
  kind: string;
  title: string;
  description: string;
  side?: ReactNode;
};

function PageHeader({ index, kind, title, description, side }: PageHeaderProps) {
  return (
    <header className={styles.pageHead}>
      <div className={styles.headText}>
        <p className={styles.headKicker}>
          <b>{index}</b>
          <span>/</span>
          <span>{kind}</span>
        </p>
        <div className={styles.headLine}>
          <h1>{title}</h1>
          <p className={styles.headDesc}>{description}</p>
        </div>
      </div>
      {side ? <div className={styles.headSide}>{side}</div> : null}
    </header>
  );
}

export default PageHeader;
