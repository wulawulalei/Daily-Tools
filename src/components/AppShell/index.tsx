import { Blocks, LayoutGrid, ShieldCheck } from 'lucide-react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { tools } from '../../tools';
import Chip from '../Chip';
import styles from './index.module.less';

function AppShell() {
  return (
    <div className={styles.appFrame}>
      <aside className={styles.rail}>
        <Link className={styles.railBrand} to="/" aria-label="Daily Tools 总览">
          <span className={styles.railMark}>
            <Blocks size={17} strokeWidth={2} />
          </span>
          <span className={styles.railName}>
            Daily Tools
            <small>WORKBENCH</small>
          </span>
        </Link>

        <nav className={styles.railNav} aria-label="工具导航">
          <p className={styles.railLabel}>工作台</p>
          <NavLink className={styles.railLink} to="/" end title="总览">
            <span className={styles.railIndex}>00</span>
            <LayoutGrid size={16} strokeWidth={1.8} />
            <span className={styles.railCell}>总览</span>
            <span className={styles.railKind}>ALL</span>
          </NavLink>

          <p className={styles.railLabel}>工具</p>
          {tools.map(({ id, path, name, label, icon: Icon }, index) => (
            <NavLink className={styles.railLink} key={id} to={path} title={name}>
              <span className={styles.railIndex}>{String(index + 1).padStart(2, '0')}</span>
              <Icon size={16} strokeWidth={1.8} />
              <span className={styles.railCell}>{name}</span>
              <span className={styles.railKind}>{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className={styles.railFoot}>
          <div className={styles.railNote}>
            <ShieldCheck size={15} strokeWidth={1.9} />
            <span>
              <b>本地优先</b>
              <small>图片与文字只在浏览器里处理</small>
            </span>
          </div>
          <p className={styles.railVersion}>V0.1 · LOCAL FIRST</p>
        </div>
      </aside>

      <div className={styles.frameMain}>
        <header className={styles.mobileBar}>
          <div className={styles.mobileTop}>
            <Link className={styles.mobileBrand} to="/">
              <span className={styles.mobileMark}>
                <Blocks size={15} strokeWidth={2} />
              </span>
              Daily Tools
            </Link>
            <Chip>本地优先</Chip>
          </div>
          <nav className={styles.mobileNav} aria-label="工具导航">
            <NavLink className={styles.mobileLink} to="/" end>
              <LayoutGrid size={13} />
              总览
            </NavLink>
            {tools.map(({ id, path, name, icon: Icon }) => (
              <NavLink className={styles.mobileLink} key={id} to={path}>
                <Icon size={13} />
                {name}
              </NavLink>
            ))}
          </nav>
        </header>

        <Outlet />
      </div>
    </div>
  );
}

export default AppShell;
