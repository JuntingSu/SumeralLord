import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { IconSprite } from './components/Icon';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* 图标 sprite 全局挂一次：组件内 <use href="#i-*"> 靠它解析 */}
    <IconSprite />
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
);
