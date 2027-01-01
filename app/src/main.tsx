import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles.css';

async function bootstrap(): Promise<void> {
  // 浏览器里跑的是假 IPC 桥（只为界面走查与截图），桌面壳里绝不可能装上它，
  // 而且它只在 DEV 分支被动态导入——生产产物里连这段代码都不会出现。
  if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) {
    const { install, applyDevTab } = await import('./lib/devMockBridge');
    install();
    await applyDevTab();
  }
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void bootstrap();
