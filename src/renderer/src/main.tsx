import { createRoot } from 'react-dom/client';
import App from './App';
import { installRendererGc } from './lib/renderer-gc';
import './styles.css';

installRendererGc();

// Mark transparent/capture routes before React paints so a lazily loaded
// recording window never flashes the app's light/dark background.
const initialRoute = (window.location.hash.replace(/^#/, '').split('?')[0] || '/home').slice(1);
document.body.dataset.route = initialRoute;

const root = document.getElementById('root');
if (!root) throw new Error('Missing app root');
createRoot(root).render(<App />);
