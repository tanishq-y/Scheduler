import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

function App() {
  return (
    <main>
      <h1>Kanban</h1>
      <p>Workspace setup is in progress.</p>
    </main>
  );
}

const root = document.getElementById('root');

if (root === null) {
  throw new Error('The Kanban application root is missing.');
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
