import { lazy, Suspense, useEffect } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import Public from './Public';
import { getToken, SESSION_ENDED } from './api';

// Its own download, fetched while the visitor is still on the cover.
const loadApp = () => import('./Dashboard');
const Dashboard = lazy(loadApp);

const VIEWS = { '/': 'home', '/login': 'login', '/register': 'register' };

function App() {
  const navigate = useNavigate();
  const path = useLocation().pathname.replace(/(.)\/+$/, '$1');

  useEffect(() => { loadApp().catch(() => {}); }, []);
  useEffect(() => {
    const toLogin = () => navigate('/login', { replace: true });
    // Signing out in one tab signs the others out too.
    const onStorage = e => { if (e.key === 'token' && !e.newValue) toLogin(); };
    window.addEventListener(SESSION_ENDED, toLogin);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(SESSION_ENDED, toLogin);
      window.removeEventListener('storage', onStorage);
    };
  }, [navigate]);

  const [, area, tab = 'documents', docId] = path.split('/');
  const inApp = area === 'dashboard';
  if (inApp && !getToken()) return <Navigate to="/login" replace />;
  if (!inApp && getToken()) return <Navigate to="/dashboard" replace />;
  if (!inApp && !VIEWS[path]) return <Navigate to="/" replace />;

  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence initial={false}>
        {inApp
          // Stays put on the way out while the cover closes over it.
          ? <motion.div key="app" exit={{ opacity: 0.99, transition: { duration: 1.2 } }}><Suspense fallback={null}><Dashboard tab={tab} docId={Number(docId) || null} /></Suspense></motion.div>
          : <Public key="public" view={VIEWS[path]} />}
      </AnimatePresence>
    </MotionConfig>
  );
}

export default App;
