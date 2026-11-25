import { createRoot } from 'react-dom/client';
import './index.css';
import AppRouter from './router';

const container = document.getElementById('root');
if (!container) throw new Error('未找到 #root 挂载节点');

createRoot(container).render(<AppRouter />);
