import type { ReactNode } from 'react';
import styles from './index.module.less';

type SectionLabelProps = {
  children: ReactNode;
  className?: string;
};

function SectionLabel({ children, className }: SectionLabelProps) {
  return <p className={[styles.label, className].filter(Boolean).join(' ')}>{children}</p>;
}

export default SectionLabel;
