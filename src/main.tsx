import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { connectLocalWindow } from './local-window';
import './styles.css';

connectLocalWindow();
createRoot(document.getElementById('root')!).render(<App />);
