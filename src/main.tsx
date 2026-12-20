import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import './workspace.css'
import './editor.css'

document.documentElement.dataset.platform = window.studio?.platform ?? (navigator.platform.startsWith('Mac') ? 'darwin' : 'win32')

ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)
