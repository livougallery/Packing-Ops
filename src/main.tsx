import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Registrasi Service Worker PWA secara otomatis
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Abaikan jika dijalankan di lingkungan yang memblokir SW
    });
  });
}

createRoot(document.getElementById('root')!).render(<App />);

