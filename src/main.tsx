import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './ui/App';
import { AppUpdateBanner, startAppUpdates } from './ui/appUpdate';
import { StorageBoundary } from './ui/SyncSection';
import './ui/styles.css';

startAppUpdates(registerSW);
void navigator.storage?.persist?.();
createRoot(document.getElementById('root')!).render(<><AppUpdateBanner /><StorageBoundary><App /></StorageBoundary></>);
