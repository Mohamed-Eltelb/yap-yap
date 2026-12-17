import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AppTooltip } from './components/AppTooltip';
import { DesktopAssistantPanel } from './components/DesktopAssistantPanel';
import { DesktopAssistantMarkup } from './components/DesktopAssistantMarkup';
import './index.css';

const isDesktopAssistant = window.location.hash === '#/desktop-assistant';
const isAssistantMarkup = window.location.hash === '#/assistant-markup';
if (isAssistantMarkup) document.documentElement.classList.add('assistant-markup-mode');
if (isDesktopAssistant) document.documentElement.classList.add('desktop-assistant-mode');
if (window.location.hash === '#/hud') {
  document.documentElement.classList.add('hud-mode');
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isAssistantMarkup ? <DesktopAssistantMarkup /> : isDesktopAssistant ? <DesktopAssistantPanel /> : <><App /><AppTooltip /></>}
  </StrictMode>
);
