import type { ReactNode } from 'react';
import styles from './index.module.less';

type BoxProps = {
  children: ReactNode;
  className?: string;
};

/** 页面外层：撑满工作区、左右留白由 --pad-x 控制 */
export function Page({ children, className }: BoxProps) {
  return <div className={[styles.page, className].filter(Boolean).join(' ')}>{children}</div>;
}

/** 页头之下的内容区：纵向弹性容器，工作区默认填满剩余高度 */
export function PageBody({ children, className }: BoxProps) {
  return <div className={[styles.body, className].filter(Boolean).join(' ')}>{children}</div>;
}

export default Page;
