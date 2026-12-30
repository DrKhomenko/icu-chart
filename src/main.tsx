import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './ui/App';
import { StorageBoundary } from './ui/SyncSection';
import './ui/styles.css';

registerSW({ immediate: true });
void navigator.storage?.persist?.();
createRoot(document.getElementById('root')!).render(<StorageBoundary><App /></StorageBoundary>);
