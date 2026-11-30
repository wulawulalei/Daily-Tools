import type { ButtonHTMLAttributes } from 'react';
import styles from './index.module.less';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost' | 'text';
};

function Button({ variant = 'ghost', type = 'button', className, ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={[styles.btn, styles[variant], className].filter(Boolean).join(' ')}
      {...rest}
    />
  );
}

export default Button;
