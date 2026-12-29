const { icons, getFontLinks, getBaseStyles, escapeHtml } = require('../shared/theme');

const renderAdminProcessDetail = (process) => {
    const stats = process.stats || {};
    const successEmails = process.successEmails || [];
    const alreadyConnectedEmails = process.alreadyConnectedEmails || [];
    const alreadyInDatabaseEmails = process.alreadyInDatabaseEmails || [];
    const logs = process.logs || [];

    const total = stats.total || 0;
    const processed = stats.processed || 0;
    const progress = total > 0 ? (processed / total) * 100 : 0;
    const successRate = total > 0 ? ((stats.success || 0) / total) * 100 : 0;

    const badgeClass = process.status === 'completed' ? 'badge-success'
        : (process.status === 'running' || process.status === 'queue') ? 'badge-warning'
        : process.status === 'canceled' ? 'badge-danger' : 'badge-info';

    const metricItems = [
        { label: 'Total', value: stats.total || 0, cls: '' },
        { label: 'Processed', value: stats.processed || 0, cls: 'accent' },
        { label: 'Success', value: stats.success || 0, cls: 'success' },
        { label: 'Failed', value: stats.failed || 0, cls: 'danger' },
        { label: 'Not Found', value: stats.notFound || 0, cls: '' },
        { label: 'Wrong Password', value: stats.wrongPassword || 0, cls: '' },
        { label: 'Already Connected', value: stats.alreadyConnected || 0, cls: 'warning' },
        { label: 'Already in DB', value: stats.alreadyInDatabase || 0, cls: 'violet' },
        { label: 'Captcha (login)', value: stats.captchaLogin || stats.captcha || 0, cls: '' },
        { label: 'Captcha (registrasi)', value: stats.captchaRegister || 0, cls: '' },
        { label: 'Email Already in Use', value: stats.emailAlreadyInUse || 0, cls: 'warning' },
        { label: 'Registrasi Gagal', value: stats.registrasiGagal || 0, cls: 'danger' },
        { label: 'Proxy Gagal', value: stats.proxyGagal || 0, cls: 'violet' },
        { label: 'Browser Gagal', value: stats.browserGagal || 0, cls: 'violet' },
        { label: 'Timeout', value: stats.timeoutGagal || 0, cls: '' },
        { label: 'Google Ditolak', value: stats.rejectedGoogle || 0, cls: 'danger' },
        { label: 'Lainnya', value: stats.otherFailures || 0, cls: '' },
        { label: '2FA Required', value: stats.twoFA || 0, cls: '' },
        { label: 'Challenge Login', value: stats.challengeLogin || 0, cls: '' },
        { label: 'Skipped (sudah punya token)', value: stats.skippedInDb || 0, cls: '' },
        { label: 'Skipped (sebab lain)', value: Math.max(0, (stats.skipped || 0) - (stats.skippedInDb || 0)), cls: '' }
    ];

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Process ${process.processorId.substring(0, 8)} — Admin Console</title>
    <meta http-equiv="refresh" content="10">
    ${getFontLinks()}
    <style>
        ${getBaseStyles()}

        .info-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
            gap: 12px;
        }

        .info-tile {
            padding: 13px 15px;
            background: var(--bg-elevated);
            border: 1px solid var(--border-subtle);
            border-radius: var(--radius-md);
        }

        .info-label {
            font-size: 11px;
            color: var(--text-muted);
            text-transform: uppercase;
            letter-spacing: 0.05em;
            font-weight: 600;
            margin-bottom: 5px;
        }

        .info-value {
            font-size: 13.5px;
            color: var(--text-primary);
            word-break: break-all;
            font-weight: 500;
        }

        .section-gap {
            margin-bottom: 20px;
        }

        .section-heading {
            font-size: 14px;
            font-weight: 600;
            color: var(--text-secondary);
            margin-bottom: 12px;
            display: flex;
            align-items: center;
            gap: 8px;
        }

        .more-note {
            margin-top: 12px;
            color: var(--text-muted);
            font-size: 12.5px;
        }
    </style>
</head>
<body>
    <nav class="nav">
        <div class="nav-content">
            <div class="nav-left">
                <div class="brand-mark">${icons.activity}</div>
                <div class="nav-title-group">
                    <div class="nav-title">Process Detail</div>
                    <div class="nav-subtitle">${process.processorId}</div>
                </div>
            </div>
            <div class="nav-right">
                <span class="badge badge-neutral">${icons.refresh}<span>Auto-refresh 10s</span></span>
                <a href="/admin" class="btn btn-sm">
                    ${icons.arrowLeft}
                    <span>Back to Dashboard</span>
                </a>
            </div>
        </div>
    </nav>

    <div class="container">
        <!-- Basic Info -->
        <div class="card section-gap">
            <div class="card-header">
                <div>
                    <h1 style="font-size: 20px; font-weight: 700; letter-spacing: -0.02em;">${escapeHtml(process.username)}</h1>
                    <p style="color: var(--text-secondary); font-size: 13px; margin-top: 2px;">${escapeHtml(process.fileName)}</p>
                </div>
                <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                    <span class="badge ${badgeClass}">
                        <span class="badge-dot"></span>
                        ${process.status}
                    </span>
                    ${(process.status === 'running' || process.status === 'queue') && !process.canceled ? `
                    <form action="/admin/cancel/${process.processorId}" method="POST" style="margin: 0;">
                        <button type="submit" class="btn btn-danger btn-sm">Cancel Process</button>
                    </form>
                    ` : ''}
                </div>
            </div>
            <div class="info-grid">
                <div class="info-tile">
                    <div class="info-label">Start Time</div>
                    <div class="info-value mono" style="font-size: 12.5px;">${new Date(process.startTime || process.createdAt).toLocaleString()}</div>
                </div>
                <div class="info-tile">
                    <div class="info-label">End Time</div>
                    <div class="info-value mono" style="font-size: 12.5px;">${process.endTime || process.completedAt ? new Date(process.endTime || process.completedAt).toLocaleString() : 'In progress'}</div>
                </div>
                <div class="info-tile">
                    <div class="info-label">Processor ID</div>
                    <div class="info-value mono" style="font-size: 12.5px;">${process.processorId}</div>
                </div>
                <div class="info-tile">
                    <div class="info-label">Success Rate</div>
                    <div class="info-value tabular" style="color: var(--success); font-weight: 700;">${successRate.toFixed(1)}%</div>
                </div>
            </div>
        </div>

        <!-- Progress -->
        <div class="card section-gap">
            <div class="card-header" style="margin-bottom: 12px;">
                <div class="card-title">${icons.activity}<span>Execution Progress</span></div>
                <span class="mono" style="font-size: 13px; color: var(--accent); font-weight: 600;">${progress.toFixed(1)}%</span>
            </div>
            <div class="progress-bar progress-bar-lg">
                <div class="progress-fill" style="width: ${progress}%"></div>
            </div>
            <div style="display: flex; justify-content: space-between; margin-top: 10px; font-size: 12px; color: var(--text-muted);" class="mono">
                <span>${processed} / ${total} accounts processed</span>
                <span>${stats.success || 0} succeeded</span>
            </div>
        </div>

        <!-- Statistics -->
        <h2 class="section-heading">${icons.barChart}<span>Detailed Telemetry</span></h2>
        <div class="grid-6">
            ${metricItems.map(m => `
                <div class="stat-card">
                    <div class="stat-label"><span>${m.label}</span></div>
                    <div class="stat-value ${m.cls}" style="font-size: 24px;">${m.value}</div>
                </div>
            `).join('')}
        </div>

        <!-- Jumlah kegagalan yang belum masuk kategori mana pun -->
        <div style="margin: 10px 0 4px; font-size: 12px; color: var(--text-muted);" class="mono">
            ${(() => {
                const kategori = ['notFound','wrongPassword','alreadyConnected','alreadyInDatabase','captcha','captchaLogin','captchaRegister','emailAlreadyInUse','registrasiGagal','proxyGagal','browserGagal','timeoutGagal','rejectedGoogle','otherFailures','twoFA','challengeLogin'];
                const totalKategori = kategori.reduce((n, k) => n + (stats[k] || 0), 0);
                const sisa = Math.max(0, (stats.failed || 0) - totalKategori);
                return `${totalKategori} dari ${stats.failed || 0} kegagalan punya kategori${sisa > 0 ? ` · <span style="color: var(--danger)">${sisa} belum terkategori</span>` : ''}`;
            })()}
        </div>

        <!-- Akun gagal & alasannya -->
        ${(process.failedData && process.failedData.length > 0) ? `
        <div class="card section-gap">
            <div class="card-header">
                <div class="card-title">${icons.list}<span>Akun Gagal &amp; Alasannya (${process.failedData.length})</span></div>
            </div>
            <div class="email-grid">
                ${process.failedData.map(f => `
                    <div class="email-chip mono" style="display:flex;justify-content:space-between;gap:10px">
                        <span>${escapeHtml(f.email || '-')}</span>
                        <span style="color:var(--danger)">${escapeHtml(f.errorType || f.message || 'unknown')}</span>
                    </div>`).join('')}
            </div>
        </div>
        ` : ''}

        <!-- Success Emails -->
        ${successEmails.length > 0 ? `
        <div class="card section-gap">
            <div class="card-header">
                <div class="card-title" style="color: var(--success);">${icons.checkCircle}<span>Success Results (${successEmails.length})</span></div>
                <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                    <a href="/admin/download-success/${process.processorId}" class="btn btn-sm">${icons.download}<span>Download TXT</span></a>
                    <a href="/admin/download-success-excel/${process.processorId}" class="btn btn-primary btn-sm">${icons.download}<span>Download Excel</span></a>
                </div>
            </div>
            <div class="email-grid">
                ${successEmails.slice(0, 50).map(email => `<div class="email-item success">${escapeHtml(email)}</div>`).join('')}
            </div>
            ${successEmails.length > 50 ? `<p class="more-note">... and ${successEmails.length - 50} more accounts (download full file above).</p>` : ''}
        </div>
        ` : ''}

        <!-- Already Connected -->
        ${alreadyConnectedEmails.length > 0 ? `
        <div class="card section-gap">
            <div class="card-header">
                <div class="card-title" style="color: var(--warning);">${icons.zap}<span>Already Connected (${alreadyConnectedEmails.length})</span></div>
                <a href="/admin/download-connected/${process.processorId}" class="btn btn-sm">${icons.download}<span>Download</span></a>
            </div>
            <div class="email-grid">
                ${alreadyConnectedEmails.slice(0, 50).map(email => `<div class="email-item connected">${escapeHtml(email)}</div>`).join('')}
            </div>
            ${alreadyConnectedEmails.length > 50 ? `<p class="more-note">... and ${alreadyConnectedEmails.length - 50} more accounts.</p>` : ''}
        </div>
        ` : ''}

        <!-- Already in Database -->
        ${alreadyInDatabaseEmails.length > 0 ? `
        <div class="card section-gap">
            <div class="card-header">
                <div class="card-title" style="color: var(--violet);">${icons.database}<span>Already in Database (${alreadyInDatabaseEmails.length})</span></div>
                <a href="/admin/download-database/${process.processorId}" class="btn btn-sm">${icons.download}<span>Download</span></a>
            </div>
            <div class="email-grid">
                ${alreadyInDatabaseEmails.slice(0, 50).map(email => `<div class="email-item database">${escapeHtml(email)}</div>`).join('')}
            </div>
            ${alreadyInDatabaseEmails.length > 50 ? `<p class="more-note">... and ${alreadyInDatabaseEmails.length - 50} more accounts.</p>` : ''}
        </div>
        ` : ''}

        <!-- Logs -->
        ${logs.length > 0 ? `
        <div class="card">
            <div class="card-header">
                <div class="card-title">${icons.terminal}<span>Process Logs</span></div>
                <span class="badge badge-neutral mono">${logs.length} lines</span>
            </div>
            <div class="logs-container">
                ${logs.map(log => `<div class="log-line">${escapeHtml(log)}</div>`).join('')}
            </div>
        </div>
        ` : ''}
    </div>
</body>
</html>
    `;
};

module.exports = { renderAdminProcessDetail };
