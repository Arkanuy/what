const { icons, getFontLinks, getBaseStyles, escapeHtml } = require('../shared/theme');

const renderUserProcessDetail = (process, canDownloadSuccess = false, extras = {}) => {
    const stats = process.stats || {};
    const successEmails = process.successEmails || [];
    const alreadyConnectedEmails = process.alreadyConnectedEmails || [];
    const alreadyInDatabaseEmails = process.alreadyInDatabaseEmails || [];
    const logs = process.logs || [];
    const failedData = extras.failedData || (process.failedData || []).map(f => ({
        email: f.email || '',
        errorType: f.errorType || f.message || 'unknown'
    }));
    const alasanLainnya = extras.lainnya || (process.otherFailureReasons
        ? (Array.isArray(process.otherFailureReasons) ? process.otherFailureReasons : [process.otherFailureReasons])
        : []);

    const total = stats.total || 0;
    const processed = stats.processed || 0;
    const success = stats.success || 0;
    const failed = stats.failed || 0;
    // Progress tidak boleh >100%. Data lama bisa sudah kotor (processed >
    // total akibat dobel-hitung), jadi di-clamp + diberi catatan.
    const progressRaw = total > 0 ? (processed / total) * 100 : 0;
    const progress = Math.min(100, progressRaw);
    const progressOver = progressRaw > 100.0001;
    const successRate = total > 0 ? (success / total) * 100 : 0;

    const statusClass = process.status === 'completed' ? 'badge-success'
        : (process.status === 'running' || process.status === 'queue') ? 'badge-warning'
        : process.status === 'canceled' ? 'badge-danger' : 'badge-neutral';
    const statusLabel = (process.status === 'queue' || process.status === 'running')
        ? 'Processing'
        : process.status.charAt(0).toUpperCase() + process.status.slice(1);

    const breakdowns = [
        { label: 'Email Not Found', value: stats.notFound || 0, color: 'var(--warning)' },
        { label: 'Wrong Password', value: stats.wrongPassword || 0, color: 'var(--violet)' },
        { label: 'Captcha (login)', value: stats.captchaLogin || stats.captcha || 0, color: 'var(--danger)' },
        { label: 'Captcha (registrasi)', value: stats.captchaRegister || 0, color: 'var(--danger)' },
        { label: '2FA Required', value: stats.twoFA || 0, color: 'var(--accent)' },
        { label: 'Challenge Login', value: stats.challengeLogin || 0, color: '#22d3ee' },
        { label: 'Email Already in Use', value: stats.emailAlreadyInUse || 0, color: 'var(--warning)' },
        { label: 'Registrasi Gagal', value: stats.registrasiGagal || 0, color: 'var(--danger)' },
        { label: 'Proxy Gagal', value: stats.proxyGagal || 0, color: 'var(--violet)' },
        { label: 'Browser Gagal', value: stats.browserGagal || 0, color: 'var(--violet)' },
        { label: 'Timeout', value: stats.timeoutGagal || 0, color: 'var(--warning)' },
        { label: 'Google Ditolak', value: stats.rejectedGoogle || 0, color: 'var(--danger)' },
        { label: 'Already Connected', value: stats.alreadyConnected || 0, color: 'var(--warning)' },
        { label: 'In Database', value: stats.alreadyInDatabase || 0, color: 'var(--violet)' },
        { label: 'Lainnya', value: stats.otherFailures || 0, color: 'var(--text-muted)' },
        { label: 'Skipped — sudah punya token (tidak perlu diproses)', value: (stats.skippedInDb || 0), color: 'var(--text-muted)' },
        { label: 'Skipped — dilewati sebab lain', value: Math.max(0, (stats.skipped || 0) - (stats.skippedInDb || 0)), color: 'var(--text-muted)' }
    ].filter(item => item.value > 0);

    // Selisih failed vs jumlah kategori = ada kegagalan yang belum terkategori.
    // Hitung per-field supaya tidak dobel antara captcha (lama) dan captchaLogin.
    const kategoriTotal =
        (stats.notFound || 0) + (stats.wrongPassword || 0) + (stats.alreadyConnected || 0) +
        (stats.alreadyInDatabase || 0) + (stats.captcha || 0) + (stats.captchaLogin || 0) +
        (stats.captchaRegister || 0) + (stats.emailAlreadyInUse || 0) + (stats.registrasiGagal || 0) +
        (stats.proxyGagal || 0) + (stats.browserGagal || 0) + (stats.timeoutGagal || 0) +
        (stats.rejectedGoogle || 0) + (stats.otherFailures || 0) + (stats.twoFA || 0) +
        (stats.challengeLogin || 0);
    const belumTerkategori = Math.max(0, failed - kategoriTotal);

    // INVARIANT hanya berlaku saat proses SUDAH SELESAI.
    //   - selama running/queue : acuan = processed (sisa akun belum disentuh)
    //   - setelah completed     : acuan = total
    const skippedTotal = stats.skipped || 0;
    const invariantSum = success + failed + skippedTotal;
    const sudahSelesai = ['completed', 'canceled', 'failed'].includes(String(process.status || ''));
    const acuan = sudahSelesai ? total : processed;
    const invariantOk = acuan > 0 ? invariantSum === acuan : true;

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Process ${process.processorId.substring(0, 8)} — Gmail Bypass Console</title>
    <meta http-equiv="refresh" content="10">
    ${getFontLinks()}
    <style>
        ${getBaseStyles()}

        .info-list {
            display: flex;
            flex-direction: column;
        }

        .info-row {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 12px;
            padding: 11px 0;
            border-bottom: 1px solid var(--border-subtle);
            font-size: 13px;
        }

        .info-row:first-child { padding-top: 0; }
        .info-row:last-child { border-bottom: none; padding-bottom: 0; }

        .info-label {
            color: var(--text-muted);
            font-weight: 500;
        }

        .info-value {
            color: var(--text-primary);
            font-weight: 500;
            text-align: right;
            word-break: break-all;
        }

        .mini-stats {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 12px;
        }

        .mini-stat {
            background: var(--bg-elevated);
            border: 1px solid var(--border-subtle);
            border-radius: var(--radius-md);
            padding: 16px;
        }

        .mini-stat-label {
            font-size: 12px;
            color: var(--text-muted);
            margin-bottom: 6px;
        }

        .mini-stat-value {
            font-size: 26px;
            font-weight: 700;
            letter-spacing: -0.025em;
            font-variant-numeric: tabular-nums;
            line-height: 1.1;
        }

        .breakdown-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
            gap: 12px;
        }

        .breakdown-item {
            background: var(--bg-elevated);
            border: 1px solid var(--border-subtle);
            border-radius: var(--radius-md);
            padding: 14px 16px;
            display: flex;
            flex-direction: column;
            gap: 6px;
        }

        .breakdown-head {
            display: flex;
            align-items: center;
            gap: 7px;
            font-size: 12px;
            color: var(--text-secondary);
            font-weight: 500;
        }

        .breakdown-dot {
            width: 7px;
            height: 7px;
            border-radius: 999px;
            flex-shrink: 0;
        }

        .breakdown-value {
            font-size: 22px;
            font-weight: 700;
            color: var(--text-primary);
            font-variant-numeric: tabular-nums;
        }

        .result-row {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 12px;
            flex-wrap: wrap;
        }

        .section-gap {
            margin-bottom: 20px;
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
                <a href="/user" class="btn btn-sm">
                    ${icons.arrowLeft}
                    <span>Back to Dashboard</span>
                </a>
            </div>
        </div>
    </nav>

    <div class="container">
        <div class="grid-2">
            <!-- Process Info -->
            <div class="card">
                <div class="card-header">
                    <div class="card-title">${icons.fileText}<span>Process Information</span></div>
                    <span class="badge ${statusClass}">
                        <span class="badge-dot"></span>
                        ${statusLabel}
                    </span>
                </div>

                <div class="info-list">
                    <div class="info-row">
                        <span class="info-label">Processor ID</span>
                        <span class="info-value mono">${process.processorId.substring(0, 12)}</span>
                    </div>
                    <div class="info-row">
                        <span class="info-label">Source File</span>
                        <span class="info-value">${escapeHtml(process.fileName || 'N/A')}</span>
                    </div>
                    <div class="info-row">
                        <span class="info-label">Start Time</span>
                        <span class="info-value mono" style="font-size: 12px;">${new Date(process.startTime || process.createdAt).toLocaleString('id-ID')}</span>
                    </div>
                    ${process.endTime || process.completedAt ? `
                    <div class="info-row">
                        <span class="info-label">End Time</span>
                        <span class="info-value mono" style="font-size: 12px;">${new Date(process.endTime || process.completedAt).toLocaleString('id-ID')}</span>
                    </div>
                    ` : ''}
                </div>

                ${(process.status === 'running' || process.status === 'queue') && !process.canceled ? `
                <form action="/user/cancel/${process.processorId}" method="POST" style="margin-top: 18px;">
                    <button type="submit" class="btn btn-danger" style="width: 100%;">
                        <span>Cancel Process</span>
                    </button>
                </form>
                ` : ''}
            </div>

            <!-- Statistics -->
            <div class="card">
                <div class="card-header">
                    <div class="card-title">${icons.barChart}<span>Summary Metrics</span></div>
                    <span class="mono" style="font-size: 12px; color: var(--success); font-weight: 600;">${successRate.toFixed(1)}% success</span>
                </div>
                <div class="mini-stats">
                    <div class="mini-stat">
                        <div class="mini-stat-label">Total Accounts</div>
                        <div class="mini-stat-value">${total}</div>
                    </div>
                    <div class="mini-stat">
                        <div class="mini-stat-label">Processed</div>
                        <div class="mini-stat-value" style="color: var(--accent);">${processed}</div>
                    </div>
                    <div class="mini-stat">
                        <div class="mini-stat-label">Success</div>
                        <div class="mini-stat-value" style="color: var(--success);">${success}</div>
                    </div>
                    <div class="mini-stat">
                        <div class="mini-stat-label">Failed</div>
                        <div class="mini-stat-value" style="color: var(--danger);">${failed}</div>
                    </div>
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
            ${!invariantOk ? `<div style="margin-top:10px;font-size:12px;color:var(--danger)">⚠️ Hitungan tidak seimbang: success (${success}) + failed (${failed}) + skipped (${skippedTotal}) = ${invariantSum}, seharusnya ${acuan}${sudahSelesai ? ' (total)' : ' (processed sejauh ini)'}.</div>` : ''}
            <div style="display: flex; justify-content: space-between; margin-top: 10px; font-size: 12px; color: var(--text-muted);" class="mono">
                <span>${Math.min(processed, total)} / ${total} accounts processed${progressOver ? ` <span style="color:var(--danger)">(data lama menghitung ${processed}; sudah dipotong)</span>` : ''}</span>
                <span>Success rate: ${successRate.toFixed(1)}%</span>
            </div>
        </div>

        <!-- Failure Breakdown -->
        ${breakdowns.length > 0 ? `
        <div class="card section-gap">
            <div class="card-header">
                <div class="card-title">${icons.alertTriangle}<span>Failure Breakdown</span></div>
            </div>
            <div class="breakdown-grid">
                ${breakdowns.map(item => `
                <div class="breakdown-item">
                    <div class="breakdown-head">
                        <span class="breakdown-dot" style="background: ${item.color};"></span>
                        <span>${item.label}</span>
                    </div>
                    <div class="breakdown-value">${item.value}</div>
                </div>
                `).join('')}
                ${belumTerkategori > 0 ? `
                <div class="breakdown-item">
                    <div class="breakdown-head">
                        <span class="breakdown-dot" style="background: var(--text-muted);"></span>
                        <span>Belum terkategori</span>
                    </div>
                    <div class="breakdown-value">${belumTerkategori}</div>
                </div>` : ''}
            </div>
            <div style="margin-top:12px;font-size:12px;color:var(--text-muted);line-height:1.7">
                ${kategoriTotal} dari ${failed} kegagalan punya kategori.<br>
                <strong>Skipped</strong> = akun tidak dicoba karena emailnya sudah punya token di database
                (dihitung lewat <span class="mono">skippedInDb</span>), atau dilewati sebab lain
                (duplikat di file, proses dibatalkan, akun sedang dikerjakan proses lain).
                Skipped <strong>bukan</strong> kegagalan — karena itu angkanya dipisah dari Failed.
            </div>
        </div>
        ` : ''}

        <!-- Rincian semua kegagalan -->
        ${(failedData.length > 0 || alasanLainnya.length > 0) ? `
        <div class="card section-gap">
            <div class="card-header">
                <div class="card-title">${icons.alertTriangle}<span>Rincian Kegagalan (${failedData.length + alasanLainnya.length})</span></div>
            </div>
            ${failedData.length > 0 ? `
            <div class="logs-container" style="max-height:420px">
                ${failedData.map(f => `
                <div class="log-line mono" style="display:flex;gap:12px;justify-content:space-between">
                    <span>${escapeHtml(f.email || '-')}</span>
                    <span style="color:var(--danger);white-space:nowrap">${escapeHtml(f.errorType)}</span>
                </div>`).join('')}
            </div>` : ''}
            ${alasanLainnya.length > 0 ? `
            <div style="margin-top:14px">
                <div class="card-title" style="font-size:13px">${icons.info}<span>Alasan belum terkategori (${alasanLainnya.length})</span></div>
                <div class="logs-container" style="max-height:180px;margin-top:8px">
                    ${alasanLainnya.map(a => `<div class="log-line mono">${escapeHtml(String(a))}</div>`).join('')}
                </div>
            </div>` : ''}
        </div>
        ` : ''}

        <!-- Download hasil (tanpa menampilkan daftar email sukses) -->
        ${successEmails.length > 0 ? `
        <div class="card section-gap">
            <div class="result-row">
                <div class="card-title" style="color: var(--success);">
                    ${icons.checkCircle}
                    <span>${successEmails.length} akun berhasil</span>
                </div>
                ${canDownloadSuccess ? `
                <a href="/user/download-success-excel/${process.processorId}" class="btn btn-success btn-sm">
                    ${icons.download}
                    <span>Download Excel</span>
                </a>
                ` : `<span style="font-size: 12px; color: var(--text-muted);">Download disabled by administrator</span>`}
            </div>
        </div>
        ` : ''}

        ${alreadyConnectedEmails.length > 0 ? `
        <div class="card section-gap">
            <div class="result-row">
                <div class="card-title">
                    ${icons.zap}
                    <span>Already Connected (${alreadyConnectedEmails.length})</span>
                </div>
                <span style="font-size: 12px; color: var(--text-muted);">Contact admin for download</span>
            </div>
        </div>
        ` : ''}

        ${alreadyInDatabaseEmails.length > 0 ? `
        <div class="card section-gap">
            <div class="result-row">
                <div class="card-title">
                    ${icons.database}
                    <span>Already in Database (${alreadyInDatabaseEmails.length})</span>
                </div>
                <span style="font-size: 12px; color: var(--text-muted);">Contact admin for download</span>
            </div>
        </div>
        ` : ''}

        <!-- Process Logs -->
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

module.exports = { renderUserProcessDetail };
