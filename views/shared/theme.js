// Shared design system, CSS tokens, and crisp SVG icons for all views

const icons = {
    shield: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
    zap: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
    layoutDashboard: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/></svg>`,
    users: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
    userPlus: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" x2="19" y1="8" y2="14"/><line x1="22" x2="16" y1="11" y2="11"/></svg>`,
    list: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/></svg>`,
    package: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>`,
    settings: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>`,
    activity: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>`,
    barChart: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="12" x2="12" y1="20" y2="10"/><line x1="18" x2="18" y1="20" y2="4"/><line x1="6" x2="6" y1="20" y2="16"/></svg>`,
    monitor: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/></svg>`,
    logOut: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/></svg>`,
    arrowLeft: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>`,
    upload: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/></svg>`,
    download: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>`,
    trash: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`,
    copy: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`,
    check: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    checkCircle: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`,
    alertTriangle: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" x2="12" y1="9" y2="13"/><line x1="12" x2="12.01" y1="17" y2="17"/></svg>`,
    info: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`,
    key: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>`,
    unlock: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>`,
    lock: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
    mail: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>`,
    terminal: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/></svg>`,
    database: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/></svg>`,
    server: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/></svg>`,
    plus: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" x2="12" y1="5" y2="19"/><line x1="5" x2="19" y1="12" y2="12"/></svg>`,
    clock: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
    fileText: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" x2="8" y1="13" y2="13"/><line x1="16" x2="8" y1="17" y2="17"/></svg>`,
    inbox: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>`,
    refresh: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>`,
    externalLink: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" x2="21" y1="14" y2="3"/></svg>`
};

const getFontLinks = () => `
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
`;

const getBaseStyles = () => `
    :root {
        --bg-canvas: #09090b;
        --bg-surface: #111114;
        --bg-elevated: #18181c;
        --bg-hover: #1f1f25;
        --bg-input: #0d0d10;

        --border-subtle: rgba(255, 255, 255, 0.08);
        --border-default: rgba(255, 255, 255, 0.13);
        --border-strong: rgba(255, 255, 255, 0.22);

        --text-primary: #f4f4f5;
        --text-secondary: #a1a1aa;
        --text-muted: #71717a;

        --accent: #38bdf8;
        --accent-strong: #0284c7;
        --accent-hover: #0369a1;
        --accent-soft: rgba(56, 189, 248, 0.12);
        --accent-border: rgba(56, 189, 248, 0.28);

        --success: #34d399;
        --success-strong: #059669;
        --success-soft: rgba(52, 211, 153, 0.12);
        --success-border: rgba(52, 211, 153, 0.28);

        --warning: #fbbf24;
        --warning-soft: rgba(251, 191, 36, 0.12);
        --warning-border: rgba(251, 191, 36, 0.28);

        --danger: #fb7185;
        --danger-strong: #e11d48;
        --danger-soft: rgba(251, 113, 133, 0.12);
        --danger-border: rgba(251, 113, 133, 0.28);

        --violet: #a78bfa;
        --violet-soft: rgba(167, 139, 250, 0.12);
        --violet-border: rgba(167, 139, 250, 0.28);

        --radius-sm: 8px;
        --radius-md: 12px;
        --radius-lg: 16px;
        --font-sans: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        --font-mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }

    *, *::before, *::after {
        margin: 0;
        padding: 0;
        box-sizing: border-box;
    }

    html {
        color-scheme: dark;
        -webkit-font-smoothing: antialiased;
        -moz-osx-font-smoothing: grayscale;
    }

    body {
        font-family: var(--font-sans);
        background-color: var(--bg-canvas);
        background-image: radial-gradient(ellipse 80% 45% at 50% -10%, rgba(56, 189, 248, 0.08), transparent 70%);
        color: var(--text-primary);
        min-height: 100vh;
        line-height: 1.5;
        font-size: 14px;
    }

    ::selection {
        background: rgba(56, 189, 248, 0.28);
        color: #fff;
    }

    :focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
    }

    /* Custom Scrollbars */
    ::-webkit-scrollbar {
        width: 8px;
        height: 8px;
    }
    ::-webkit-scrollbar-track {
        background: transparent;
    }
    ::-webkit-scrollbar-thumb {
        background: rgba(255, 255, 255, 0.14);
        border-radius: 999px;
    }
    ::-webkit-scrollbar-thumb:hover {
        background: rgba(255, 255, 255, 0.24);
    }

    .mono {
        font-family: var(--font-mono);
        font-variant-numeric: tabular-nums;
    }

    .tabular {
        font-variant-numeric: tabular-nums;
    }

    .hidden {
        display: none !important;
    }

    .opacity-50 {
        opacity: 0.45;
    }

    .pointer-events-none {
        pointer-events: none;
    }

    /* Top Navigation */
    .nav {
        position: sticky;
        top: 0;
        z-index: 50;
        background: rgba(9, 9, 11, 0.84);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border-bottom: 1px solid var(--border-subtle);
    }

    .nav-content {
        max-width: 1360px;
        margin: 0 auto;
        padding: 14px 24px;
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 16px;
        flex-wrap: wrap;
    }

    .nav-left {
        display: flex;
        align-items: center;
        gap: 14px;
        min-width: 0;
        flex-wrap: wrap;
        row-gap: 10px;
    }

    .brand-mark {
        width: 34px;
        height: 34px;
        border-radius: 10px;
        background: var(--accent-soft);
        border: 1px solid var(--accent-border);
        color: var(--accent);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
    }

    .nav-title-group {
        display: flex;
        flex-direction: column;
        min-width: 0;
    }

    .nav-title {
        font-size: 16px;
        font-weight: 700;
        letter-spacing: -0.02em;
        color: var(--text-primary);
        line-height: 1.25;
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .nav-subtitle {
        font-size: 12px;
        color: var(--text-muted);
        font-family: var(--font-mono);
        margin-top: 2px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        max-width: 420px;
    }

    .nav-links {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
    }

    .nav-link {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 7px 12px;
        border-radius: var(--radius-sm);
        color: var(--text-secondary);
        text-decoration: none;
        font-size: 13px;
        font-weight: 500;
        transition: background 0.15s ease, color 0.15s ease;
    }

    .nav-link:hover {
        background: var(--bg-elevated);
        color: var(--text-primary);
    }

    .nav-link.active {
        background: var(--accent-soft);
        color: var(--accent);
    }

    .nav-right {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
    }

    .user-chip {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 6px 12px;
        background: var(--bg-surface);
        border: 1px solid var(--border-subtle);
        border-radius: 999px;
        font-size: 13px;
        color: var(--text-secondary);
    }

    .user-chip strong {
        color: var(--text-primary);
        font-weight: 600;
    }

    .user-avatar {
        width: 20px;
        height: 20px;
        border-radius: 999px;
        background: var(--accent-soft);
        color: var(--accent);
        font-size: 11px;
        font-weight: 700;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        text-transform: uppercase;
    }

    /* Container & Layout */
    .container {
        max-width: 1360px;
        margin: 0 auto;
        padding: 28px 24px 48px;
    }

    .page-header {
        display: flex;
        justify-content: space-between;
        align-items: flex-end;
        gap: 16px;
        flex-wrap: wrap;
        margin-bottom: 24px;
    }

    .page-title {
        font-size: 24px;
        font-weight: 700;
        letter-spacing: -0.025em;
        color: var(--text-primary);
        line-height: 1.2;
    }

    .page-desc {
        font-size: 14px;
        color: var(--text-secondary);
        margin-top: 4px;
    }

    .grid-2 {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 20px;
        margin-bottom: 24px;
    }

    .grid-3 {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(165px, 1fr));
        gap: 14px;
        margin-bottom: 24px;
    }

    .grid-4 {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 16px;
        margin-bottom: 24px;
    }

    .grid-6 {
        display: grid;
        grid-template-columns: repeat(6, minmax(0, 1fr));
        gap: 14px;
        margin-bottom: 24px;
    }

    /* Cards & Surfaces */
    .card {
        background: var(--bg-surface);
        border: 1px solid var(--border-subtle);
        border-radius: var(--radius-lg);
        padding: 22px;
        transition: border-color 0.2s ease;
    }

    .card-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
        margin-bottom: 18px;
    }

    .card-title {
        font-size: 15px;
        font-weight: 600;
        letter-spacing: -0.01em;
        color: var(--text-primary);
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .card-title svg {
        color: var(--text-secondary);
        flex-shrink: 0;
    }

    .card-subtitle {
        font-size: 13px;
        color: var(--text-secondary);
        margin-top: 3px;
    }

    /* Stat Cards */
    .stat-card {
        background: var(--bg-surface);
        border: 1px solid var(--border-subtle);
        border-radius: var(--radius-md);
        padding: 18px 20px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        transition: border-color 0.15s ease, background 0.15s ease;
    }

    .stat-card:hover {
        border-color: var(--border-default);
        background: var(--bg-elevated);
    }

    .stat-label {
        font-size: 12px;
        font-weight: 500;
        color: var(--text-secondary);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }

    .stat-value {
        font-size: 28px;
        font-weight: 700;
        letter-spacing: -0.03em;
        color: var(--text-primary);
        line-height: 1.1;
        font-variant-numeric: tabular-nums;
    }

    .stat-value.accent { color: var(--accent); }
    .stat-value.success { color: var(--success); }
    .stat-value.warning { color: var(--warning); }
    .stat-value.danger { color: var(--danger); }
    .stat-value.violet { color: var(--violet); }

    /* Tabs */
    .tabs {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 4px;
        background: var(--bg-surface);
        border: 1px solid var(--border-subtle);
        border-radius: var(--radius-md);
        margin-bottom: 24px;
        flex-wrap: wrap;
        max-width: 100%;
    }

    .tab-btn {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        padding: 8px 14px;
        background: transparent;
        border: 1px solid transparent;
        border-radius: var(--radius-sm);
        color: var(--text-secondary);
        font-family: inherit;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.15s ease;
    }

    .tab-btn:hover {
        color: var(--text-primary);
        background: rgba(255, 255, 255, 0.04);
    }

    .tab-btn.active {
        background: var(--bg-elevated);
        color: var(--text-primary);
        border-color: var(--border-default);
        font-weight: 600;
    }

    .tab-btn.active svg {
        color: var(--accent);
    }

    .tab-content {
        display: none;
    }

    .tab-content.active {
        display: block;
        animation: fadeSlide 0.2s cubic-bezier(0.16, 1, 0.3, 1);
    }

    @keyframes fadeSlide {
        from { opacity: 0; transform: translateY(4px); }
        to { opacity: 1; transform: translateY(0); }
    }

    /* Buttons */
    .btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        padding: 9px 15px;
        border-radius: var(--radius-sm);
        font-family: inherit;
        font-size: 13px;
        font-weight: 600;
        text-decoration: none;
        cursor: pointer;
        border: 1px solid var(--border-default);
        background: var(--bg-elevated);
        color: var(--text-primary);
        transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, transform 0.1s ease;
        white-space: nowrap;
    }

    .btn:hover:not(:disabled) {
        background: var(--bg-hover);
        border-color: var(--border-strong);
    }

    .btn:active:not(:disabled) {
        transform: scale(0.985);
    }

    .btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
    }

    .btn-sm {
        padding: 6px 11px;
        font-size: 12px;
    }

    .btn-primary {
        background: var(--accent-strong);
        border-color: transparent;
        color: #ffffff;
    }

    .btn-primary:hover:not(:disabled) {
        background: var(--accent-hover);
        border-color: transparent;
    }

    .btn-success {
        background: var(--success-strong);
        border-color: transparent;
        color: #ffffff;
    }

    .btn-success:hover:not(:disabled) {
        background: #047857;
        border-color: transparent;
    }

    .btn-danger {
        background: var(--danger-soft);
        border-color: var(--danger-border);
        color: var(--danger);
    }

    .btn-danger:hover:not(:disabled) {
        background: rgba(251, 113, 133, 0.2);
        border-color: rgba(251, 113, 133, 0.45);
    }

    .btn-danger-solid {
        background: var(--danger-strong);
        border-color: transparent;
        color: #ffffff;
    }

    .btn-danger-solid:hover:not(:disabled) {
        background: #be123c;
        border-color: transparent;
    }

    .btn-warning {
        background: var(--warning-soft);
        border-color: var(--warning-border);
        color: var(--warning);
    }

    .btn-warning:hover:not(:disabled) {
        background: rgba(251, 191, 36, 0.2);
    }

    .btn-success-soft {
        background: var(--success-soft);
        border-color: var(--success-border);
        color: var(--success);
    }

    .btn-success-soft:hover:not(:disabled) {
        background: rgba(52, 211, 153, 0.2);
    }

    .btn-ghost {
        background: transparent;
        border-color: transparent;
        color: var(--text-secondary);
    }

    .btn-ghost:hover:not(:disabled) {
        background: var(--bg-elevated);
        color: var(--text-primary);
    }

    /* Forms */
    .form-group {
        display: flex;
        flex-direction: column;
        gap: 7px;
        margin-bottom: 16px;
    }

    .form-label {
        font-size: 13px;
        font-weight: 500;
        color: var(--text-secondary);
    }

    .form-input {
        width: 100%;
        padding: 10px 13px;
        background: var(--bg-input);
        border: 1px solid var(--border-default);
        border-radius: var(--radius-sm);
        color: var(--text-primary);
        font-family: inherit;
        font-size: 14px;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }

    .form-input::placeholder {
        color: var(--text-muted);
    }

    .form-input:focus {
        outline: none;
        border-color: var(--accent);
        box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.16);
    }

    .form-hint {
        font-size: 12px;
        color: var(--text-muted);
    }

    /* Badges */
    .badge {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 0.01em;
        border: 1px solid transparent;
        white-space: nowrap;
    }

    .badge-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: currentColor;
        flex-shrink: 0;
    }

    .badge-info {
        background: var(--accent-soft);
        color: var(--accent);
        border-color: var(--accent-border);
    }

    .badge-success {
        background: var(--success-soft);
        color: var(--success);
        border-color: var(--success-border);
    }

    .badge-warning {
        background: var(--warning-soft);
        color: var(--warning);
        border-color: var(--warning-border);
    }

    .badge-danger {
        background: var(--danger-soft);
        color: var(--danger);
        border-color: var(--danger-border);
    }

    .badge-violet {
        background: var(--violet-soft);
        color: var(--violet);
        border-color: var(--violet-border);
    }

    .badge-neutral {
        background: rgba(255, 255, 255, 0.06);
        color: var(--text-secondary);
        border-color: var(--border-subtle);
    }

    /* Alerts / Callouts */
    .alert {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 13px 15px;
        border-radius: var(--radius-md);
        font-size: 13px;
        line-height: 1.5;
        border: 1px solid var(--border-subtle);
        margin-bottom: 18px;
    }

    .alert svg {
        flex-shrink: 0;
        margin-top: 2px;
    }

    .alert-info {
        background: var(--accent-soft);
        border-color: var(--accent-border);
        color: #bae6fd;
    }

    .alert-warning {
        background: var(--warning-soft);
        border-color: var(--warning-border);
        color: #fde68a;
    }

    .alert-success {
        background: var(--success-soft);
        border-color: var(--success-border);
        color: #a7f3d0;
    }

    .alert-danger {
        background: var(--danger-soft);
        border-color: var(--danger-border);
        color: #fecdd3;
    }

    .alert-violet {
        background: var(--violet-soft);
        border-color: var(--violet-border);
        color: #ddd6fe;
    }

    /* Tables */
    .table-wrapper {
        overflow-x: auto;
        margin: 0 -22px -22px;
        border-top: 1px solid var(--border-subtle);
    }

    table {
        width: 100%;
        border-collapse: collapse;
        font-size: 13px;
    }

    th {
        background: rgba(255, 255, 255, 0.025);
        padding: 11px 16px;
        text-align: left;
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--text-muted);
        border-bottom: 1px solid var(--border-subtle);
        white-space: nowrap;
    }

    td {
        padding: 13px 16px;
        border-bottom: 1px solid var(--border-subtle);
        color: var(--text-secondary);
        vertical-align: middle;
    }

    tbody tr {
        transition: background 0.12s ease;
    }

    tbody tr:hover {
        background: rgba(255, 255, 255, 0.025);
    }

    tbody tr:last-child td {
        border-bottom: none;
    }

    /* List Items */
    .list-stack {
        display: flex;
        flex-direction: column;
    }

    .list-item {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        padding: 12px 0;
        border-bottom: 1px solid var(--border-subtle);
    }

    .list-item:first-child {
        padding-top: 0;
    }

    .list-item:last-child {
        border-bottom: none;
        padding-bottom: 0;
    }

    .list-item-content {
        min-width: 0;
        flex: 1;
    }

    .list-item-title {
        font-size: 14px;
        font-weight: 600;
        color: var(--text-primary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .list-item-subtitle {
        font-size: 12px;
        color: var(--text-muted);
        margin-top: 2px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .list-item-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
    }

    /* Progress Bar */
    .progress-bar {
        width: 100%;
        height: 6px;
        background: rgba(255, 255, 255, 0.08);
        border-radius: 999px;
        overflow: hidden;
    }

    .progress-bar-lg {
        height: 8px;
    }

    .progress-fill {
        height: 100%;
        background: var(--accent);
        border-radius: 999px;
        transition: width 0.35s cubic-bezier(0.16, 1, 0.3, 1);
    }

    /* Toggle Switch */
    .toggle-switch {
        position: relative;
        display: inline-block;
        width: 44px;
        height: 24px;
        flex-shrink: 0;
    }

    .toggle-switch input {
        opacity: 0;
        width: 0;
        height: 0;
    }

    .toggle-slider {
        position: absolute;
        inset: 0;
        cursor: pointer;
        background: rgba(255, 255, 255, 0.14);
        border: 1px solid var(--border-default);
        border-radius: 999px;
        transition: background 0.2s ease, border-color 0.2s ease;
    }

    .toggle-slider::before {
        content: '';
        position: absolute;
        width: 18px;
        height: 18px;
        left: 2px;
        top: 2px;
        background: #ffffff;
        border-radius: 999px;
        transition: transform 0.2s cubic-bezier(0.16, 1, 0.3, 1);
    }

    .toggle-switch input:checked + .toggle-slider {
        background: var(--success-strong);
        border-color: transparent;
    }

    .toggle-switch input:checked + .toggle-slider::before {
        transform: translateX(20px);
    }

    .toggle-switch input:focus-visible + .toggle-slider {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
    }

    /* Action Link */
    .action-link {
        color: var(--accent);
        text-decoration: none;
        font-weight: 500;
        font-size: 13px;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        transition: color 0.15s ease;
    }

    .action-link:hover {
        color: #7dd3fc;
        text-decoration: underline;
        text-underline-offset: 3px;
    }

    /* Logs Terminal */
    .logs-container {
        max-height: 380px;
        overflow-y: auto;
        background: #060608;
        border: 1px solid var(--border-subtle);
        border-radius: var(--radius-md);
        padding: 14px 16px;
        font-family: var(--font-mono);
        font-size: 12px;
        line-height: 1.65;
        color: #d4d4d8;
    }

    .log-line {
        white-space: pre-wrap;
        word-break: break-word;
        padding: 2px 0;
        border-bottom: 1px solid rgba(255, 255, 255, 0.03);
    }

    .log-line:last-child {
        border-bottom: none;
    }

    /* Empty State */
    .empty-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        padding: 44px 20px;
        color: var(--text-muted);
        gap: 10px;
    }

    .empty-state svg {
        opacity: 0.55;
    }

    .empty-state p {
        font-size: 13px;
        color: var(--text-secondary);
    }

    /* Email Pills */
    .email-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
        gap: 8px;
    }

    .email-item {
        padding: 9px 12px;
        background: var(--bg-input);
        border: 1px solid var(--border-subtle);
        border-radius: var(--radius-sm);
        font-family: var(--font-mono);
        font-size: 12px;
        color: var(--text-primary);
        word-break: break-all;
        line-height: 1.45;
    }

    .email-item.success {
        border-color: var(--success-border);
        background: rgba(52, 211, 153, 0.05);
    }

    .email-item.connected {
        border-color: var(--warning-border);
        background: rgba(251, 191, 36, 0.05);
    }

    .email-item.database {
        border-color: var(--violet-border);
        background: rgba(167, 139, 250, 0.05);
    }

    /* Responsive */
    @media (max-width: 1024px) {
        .grid-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .grid-6 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
        .grid-2 { grid-template-columns: 1fr; }
    }

    @media (max-width: 640px) {
        .nav-content { padding: 12px 16px; }
        .nav-links { margin-left: 0 !important; width: 100%; }
        .container { padding: 20px 16px 40px; }
        .grid-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .grid-6 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .card { padding: 18px; }
        .table-wrapper { margin: 0 -18px -18px; }
        th, td { padding: 10px 12px; }
    }
`;

const escapeHtml = (value) => {
    if (value === null || value === undefined) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

const safeJson = (value) => {
    return JSON.stringify(value ?? '')
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
};

module.exports = {
    icons,
    getFontLinks,
    getBaseStyles,
    escapeHtml,
    safeJson
};
