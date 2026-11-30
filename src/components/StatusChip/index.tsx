import { LoaderCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import styles from './index.module.less';

export type StatusState =
  | 'idle'
  | 'ready'
  | 'loading'
  | 'scanning'
  | 'working'
  | 'processing'
  | 'done'
  | 'error';

type StatusChipProps = {
  state?: StatusState;
  label: ReactNode;
  /** 忙碌时用旋转图标替代圆点 */
  busy?: boolean;
  className?: string;
};

function StatusChip({ state = 'ready', label, busy = false, className }: StatusChipProps) {
  return (
    <div
      className={[styles.chip, className].filter(Boolean).join(' ')}
      data-state={state}
      role="status"
      aria-live="polite"
    >
      {busy ? <LoaderCircle className={styles.spin} size={12} /> : <i className={styles.dot} />}
      <span>{label}</span>
    </div>
  );
}

export default StatusChip;
