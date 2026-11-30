import type { ReactNode } from 'react';
import styles from './index.module.less';

type ChipProps = {
  children: ReactNode;
  className?: string;
};

function Chip({ children, className }: ChipProps) {
  return <span className={[styles.chip, className].filter(Boolean).join(' ')}>{children}</span>;
}

export default Chip;
