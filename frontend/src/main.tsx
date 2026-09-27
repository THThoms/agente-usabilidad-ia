import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import UsabilityAgentPanel from './components/UsabilityAgent/UsabilityAgentPanel';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <main>
      <UsabilityAgentPanel apiBaseUrl={import.meta.env.VITE_API_URL} />
    </main>
  </StrictMode>,
);
