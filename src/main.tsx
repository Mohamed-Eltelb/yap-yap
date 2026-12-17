import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AppTooltip } from './components/AppTooltip';
import { DesktopAssistantPanel } from './components/DesktopAssistantPanel';
import { DesktopAssistantMarkup } from './components/DesktopAssistantMarkup';
import { DesktopAssistantRegion } from './components/DesktopAssistantRegion';
import './index.css';

const isDesktopAssistant = window.location.hash === '#/desktop-assistant';
const isAssistantMarkup = window.location.hash === '#/assistant-markup';
const isAssistantRegion = window.location.hash === '#/assistant-region';
if (isAssistantRegion) document.documentElement.classList.add('assistant-region-mode');
if (isAssistantMarkup) document.documentElement.classList.add('assistant-markup-mode');
if (isDesktopAssistant) document.documentElement.classList.add('desktop-assistant-mode');
if (window.location.hash === '#/hud') {
  document.documentElement.classList.add('hud-mode');
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isAssistantRegion ? <DesktopAssistantRegion /> : isAssistantMarkup ? <DesktopAssistantMarkup /> : isDesktopAssistant ? <DesktopAssistantPanel /> : <><App /><AppTooltip /></>}
  </StrictMode>
);
