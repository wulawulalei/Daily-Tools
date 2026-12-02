import { useEffect } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import PageHeader from '../../components/PageHeader';
import Chip from '../../components/Chip';
import Page from '../../components/Page';
import { tools } from '../../tools';
import styles from './index.module.less';

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function HomePage() {
  useEffect(() => {
    document.title = 'Daily Tools · 工作台';
  }, []);

  const today = new Date();
  const dateLabel = `${today.getFullYear()}.${String(today.getMonth() + 1).padStart(2, '0')}.${String(
    today.getDate(),
  ).padStart(2, '0')} ${WEEKDAYS[today.getDay()]}`;

  return (
    <Page>
      <PageHeader
        index="00"
        kind="OVERVIEW"
        title="工作台"
        description="五个日常小工具，默认在浏览器里完成；需要联网的环节都会明确提示。"
        side={<Chip>{dateLabel}</Chip>}
      />

      <div className={styles.homeBody}>
        <section className={styles.toolPanel} aria-labelledby="tool-list-title">
          <header className={styles.panelHead}>
            <div>
              <h2 id="tool-list-title">全部工具</h2>
              <p>点击任意一行进入，也可以用导航随时切换</p>
            </div>
            <span className={styles.count}>{tools.length} 个</span>
          </header>

          <div className={styles.toolList}>
            {tools.map(({ id, path, name, label, description, icon: Icon, mode, detail }, index) => (
              <Link className={styles.toolRow} key={id} to={path}>
                <span className={styles.rowIndex}>{String(index + 1).padStart(2, '0')}</span>
                <span className={styles.rowIcon}>
                  <Icon size={20} strokeWidth={1.8} />
                </span>
                <span className={styles.rowBody}>
                  <span className={styles.rowTitle}>
                    {name}
                    <em>{label}</em>
                  </span>
                  <span className={styles.rowDesc}>{description}</span>
                  <span className={styles.rowDetail}>{detail}</span>
                </span>
                <span className={styles.rowMode} data-mode={mode}>
                  <i />
                  {mode === 'local' ? '本地处理' : '需联网'}
                </span>
                <span className={styles.rowGo}>
                  <ArrowUpRight size={17} />
                </span>
              </Link>
            ))}
          </div>
        </section>

        <section className={styles.notes} aria-labelledby="notes-title">
          <div className={styles.notesHead}>
            <p className={styles.sideLabel}>NOTES</p>
            <h2 id="notes-title">使用说明</h2>
          </div>
          <ul>
            <li>识别与修复模型首次使用需联网下载，之后走浏览器缓存。</li>
            <li>刷新页面不会上传任何结果，图床链接只存在本机。</li>
          </ul>
        </section>
      </div>

      <footer className={styles.homeFoot}>
        <span>LOCAL FIRST · 图片与文字不上传服务器</span>
        <span>V0.1 · {tools.length} TOOLS</span>
      </footer>
    </Page>
  );
}

export default HomePage;
