import { useEffect } from 'react';
import { ArrowUpRight, Blocks, Grid2X2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { tools } from '../../tools';
import styles from './index.module.less';

function HomePage() {
  useEffect(() => {
    document.title = 'Daily Tools · 日常工具';
  }, []);

  return (
    <main className="app-shell">
      <header className="topbar">
        <Link className="brand" to="/" aria-label="Daily Tools 首页">
          <span className="brand-mark">
            <Blocks size={19} strokeWidth={1.9} />
          </span>
          <span>Daily Tools</span>
          <span className="brand-tag">WORKBENCH</span>
        </Link>
        <span className={styles.toolCount}>
          <Grid2X2 size={14} />
          {tools.length} 个工具
        </span>
      </header>

      <section className={styles.homeIntro}>
        <p className="eyebrow">
          <span>01</span> 日常工具
        </p>
        <h1>
          选一个工具，
          <br />
          <em>马上</em>开始。
        </h1>
        <p>常用的小事，集中放在这里。工具默认在浏览器本地处理，需要联网时会明确提示。</p>
      </section>

      <section className={styles.toolSection} aria-labelledby="tool-list-title">
        <div className={styles.sectionHeading}>
          <div>
            <p className="section-label">TOOLS</p>
            <h2 id="tool-list-title">工具列表</h2>
          </div>
          <span>持续更新</span>
        </div>

        <div className={styles.toolGrid}>
          {tools.map(({ id, path, name, label, description, icon: Icon }) => (
            <Link className={styles.toolCard} to={path} key={id}>
              <span className={styles.toolIcon}>
                <Icon size={24} strokeWidth={1.7} />
              </span>
              <span className={styles.toolTag}>{label}</span>
              <h3>{name}</h3>
              <p>{description}</p>
              <span className={styles.toolOpen}>
                打开工具
                <ArrowUpRight size={17} />
              </span>
            </Link>
          ))}
        </div>
      </section>

      <footer className={styles.homeFooter}>
        <span>DAILY TOOLS</span>
        <span>本地优先 · 数据由你掌控</span>
      </footer>
    </main>
  );
}

export default HomePage;
