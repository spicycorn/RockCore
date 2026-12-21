import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles.css';

async function bootstrap(): Promise<void> {
  // 仅开发期：纯浏览器（没有 Tauri 桌面壳）时装上假 IPC 桥，让界面能整体跑起来做无头逐屏走查。
  // 生产构建里 import.meta.env.DEV 折叠为 false，这段连同动态导入一起被剔除；
  // 门禁会搜 dist 里的 ROCKCORE_DEV_MOCK 兜底，确保开发桩不出厂。
  if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) {
    const { install } = await import('./lib/devMockBridge');
    install();
  }
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void bootstrap();
