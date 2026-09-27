import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import UsabilityAgentPanel from './components/UsabilityAgent/UsabilityAgentPanel';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <main style={{ maxWidth: 1100, margin: '0 auto', padding: 16, fontFamily: 'system-ui, sans-serif' }}>
      <UsabilityAgentPanel apiBaseUrl={import.meta.env.VITE_API_URL} />
    </main>
  </StrictMode>,
);
