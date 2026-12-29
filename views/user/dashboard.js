const { icons, getFontLinks, getBaseStyles, escapeHtml } = require('../shared/theme');

const renderUserDashboard = (username, processes, user, workerId = null, isWorker = false) => {
    const totalCount = processes.length;
    const completedCount = processes.filter(p => p.status === 'completed').length;
    const processingCount = processes.filter(p => p.status === 'queue' || p.status === 'running').length;
    const totalSuccessAccounts = processes.reduce((sum, p) => sum + ((p.stats && p.stats.success) || 0), 0);

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Dashboard — Gmail Bypass Console</title>
    ${getFontLinks()}
    <style>
        ${getBaseStyles()}

        .dropzone {
            position: relative;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            text-align: center;
            gap: 10px;
            padding: 28px 20px;
            background: var(--bg-input);
            border: 1.5px dashed var(--border-default);
            border-radius: var(--radius-md);
            cursor: pointer;
            transition: border-color 0.15s ease, background 0.15s ease;
        }

        .dropzone:hover,
        .dropzone.dragover {
            border-color: var(--accent);
            background: rgba(56, 189, 248, 0.05);
        }

        .dropzone input[type="file"] {
            position: absolute;
            inset: 0;
            opacity: 0;
            cursor: pointer;
            width: 100%;
            height: 100%;
        }

        .dropzone-icon {
            width: 42px;
            height: 42px;
            border-radius: 10px;
            background: var(--accent-soft);
            border: 1px solid var(--accent-border);
            color: var(--accent);
            display: inline-flex;
            align-items: center;
            justify-content: center;
        }

        .dropzone-title {
            font-size: 14px;
            font-weight: 600;
            color: var(--text-primary);
        }

        .dropzone-sub {
            font-size: 12px;
            color: var(--text-muted);
        }

        .file-selected {
            display: none;
            align-items: center;
            gap: 8px;
            padding: 8px 12px;
            border-radius: var(--radius-sm);
            background: var(--success-soft);
            border: 1px solid var(--success-border);
            color: var(--success);
            font-size: 12px;
            font-family: var(--font-mono);
            margin-top: 2px;
            max-width: 100%;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .file-selected.show {
            display: inline-flex;
        }

        .format-list {
            display: flex;
            flex-direction: column;
            gap: 12px;
        }

        .format-item {
            padding: 14px 16px;
            background: var(--bg-elevated);
            border: 1px solid var(--border-subtle);
            border-radius: var(--radius-md);
        }

        .format-item-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            margin-bottom: 6px;
        }

        .format-ext {
            font-family: var(--font-mono);
            font-size: 12px;
            font-weight: 600;
            color: var(--accent);
            background: var(--accent-soft);
            border: 1px solid var(--accent-border);
            padding: 2px 8px;
            border-radius: 6px;
        }

        .format-desc {
            font-size: 13px;
            color: var(--text-secondary);
        }

        .format-example {
            margin-top: 8px;
            padding: 8px 10px;
            background: var(--bg-input);
            border: 1px solid var(--border-subtle);
            border-radius: 6px;
            font-family: var(--font-mono);
            font-size: 12px;
            color: var(--text-muted);
        }

        .progress-cell {
            min-width: 130px;
        }

        .progress-meta {
            display: flex;
            justify-content: space-between;
            font-size: 11.5px;
            color: var(--text-muted);
            margin-bottom: 5px;
            font-family: var(--font-mono);
        }
    </style>
</head>
<body>
    <nav class="nav">
        <div class="nav-content">
            <div class="nav-left">
                <div class="brand-mark">${icons.shield}</div>
                <div class="nav-title-group">
                    <div class="nav-title">User Console</div>
                </div>
            </div>
            <div class="nav-right">
                ${isWorker ? `<span class="badge badge-info">${icons.server}<span>Worker: ${escapeHtml(workerId)}</span></span>` : ''}
                ${user && user.customSettings && user.customSettings.enabled ? `<span class="badge badge-violet">${icons.settings}<span>Custom Settings</span></span>` : ''}
                <div class="user-chip">
                    <span class="user-avatar">${escapeHtml((username || 'U').charAt(0))}</span>
                    <strong>${escapeHtml(username)}</strong>
                </div>
                <a href="/logout" class="btn btn-sm">
                    ${icons.logOut}
                    <span>Logout</span>
                </a>
            </div>
        </div>
    </nav>

    <div class="container">
        <header class="page-header">
            <div>
                <h1 class="page-title">Processing Dashboard</h1>
                <p class="page-desc">Upload account batches and monitor live bypass execution.</p>
            </div>
        </header>

        ${isWorker ? `
        <div class="alert alert-info">
            ${icons.server}
            <div>
                <strong>Worker Node Connected (${escapeHtml(workerId)})</strong> — Uploads are automatically forwarded to the main server for distributed processing.
            </div>
        </div>
        ` : ''}

        ${user && user.customSettings && user.customSettings.enabled ? `
        <div class="alert alert-violet">
            ${icons.settings}
            <div>
                <strong>Custom Settings Active</strong> — Auto Password Change is currently <strong>${user.customSettings.changePassword ? 'Enabled' : 'Disabled'}</strong> for your account.
            </div>
        </div>
        ` : ''}

        <!-- Summary Stats -->
        <div class="grid-4">
            <div class="stat-card">
                <div class="stat-label"><span>Total Runs</span>${icons.list}</div>
                <div class="stat-value">${totalCount}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label"><span>Completed</span>${icons.checkCircle}</div>
                <div class="stat-value success">${completedCount}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label"><span>Processing</span>${icons.activity}</div>
                <div class="stat-value warning">${processingCount}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label"><span>Total Success Accounts</span>${icons.zap}</div>
                <div class="stat-value accent">${totalSuccessAccounts}</div>
            </div>
        </div>

        <!-- Upload & Format Guide -->
        <div class="grid-2">
            <div class="card">
                <div class="card-header">
                    <div class="card-title">${icons.upload}<span>Upload Account Batch</span></div>
                </div>
                <form action="/user/upload" method="POST" enctype="multipart/form-data" style="display: flex; flex-direction: column; gap: 16px;">
                    <label class="dropzone" id="dropzone">
                        <input type="file" name="file" id="fileInput" accept=".txt,.xlsx" required>
                        <div class="dropzone-icon">${icons.upload}</div>
                        <div class="dropzone-title">Click to choose a file or drag &amp; drop</div>
                        <div class="dropzone-sub">Supported formats: .txt or .xlsx</div>
                        <div class="file-selected" id="fileSelected"></div>
                    </label>
                    <button type="submit" class="btn btn-primary" style="width: 100%; padding: 11px 16px;">
                        ${icons.zap}
                        <span>Start Processing</span>
                    </button>
                </form>
            </div>

            <div class="card">
                <div class="card-header">
                    <div class="card-title">${icons.fileText}<span>Supported File Formats</span></div>
                </div>
                <div class="format-list">
                    <div class="format-item">
                        <div class="format-item-head">
                            <span style="font-weight: 600; font-size: 13px;">Plain Text List</span>
                            <span class="format-ext">.txt</span>
                        </div>
                        <div class="format-desc">One account per line, separated by a pipe character.</div>
                        <div class="format-example">user@gmail.com|Password123</div>
                    </div>
                    <div class="format-item">
                        <div class="format-item-head">
                            <span style="font-weight: 600; font-size: 13px;">Excel Spreadsheet</span>
                            <span class="format-ext">.xlsx</span>
                        </div>
                        <div class="format-desc">Place Gmail addresses in Column A and passwords in Column B.</div>
                        <div class="format-example">Col A: user@gmail.com &nbsp;|&nbsp; Col B: Password123</div>
                    </div>
                </div>
            </div>
        </div>

        <!-- Processing History -->
        <div class="card">
            <div class="card-header">
                <div>
                    <div class="card-title">${icons.clock}<span>Processing History</span></div>
                    <div class="card-subtitle">All batch runs submitted from your account</div>
                </div>
                <span class="badge badge-neutral tabular">${totalCount} total</span>
            </div>

            ${processes.length > 0 ? `
            <div class="table-wrapper">
                <table>
                    <thead>
                        <tr>
                            <th>Process ID</th>
                            <th>File Name</th>
                            <th>Status</th>
                            <th>Progress</th>
                            <th>Success</th>
                            <th>Start Time</th>
                            <th style="text-align: right;">Action</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${processes.map(proc => {
                            const pct = proc.stats.total > 0 ? Math.round((proc.stats.processed / proc.stats.total) * 100) : 0;
                            const statusClass = proc.status === 'completed' ? 'badge-success'
                                : (proc.status === 'processing' || proc.status === 'running' || proc.status === 'queue') ? 'badge-warning'
                                : proc.status === 'canceled' ? 'badge-danger' : 'badge-neutral';
                            const statusLabel = (proc.status === 'queue' || proc.status === 'running')
                                ? 'Processing'
                                : proc.status.charAt(0).toUpperCase() + proc.status.slice(1);
                            return `
                            <tr>
                                <td class="mono" style="color: var(--text-primary);">${escapeHtml(proc.processorId.substring(0, 8))}</td>
                                <td style="color: var(--text-primary); font-weight: 500;">${escapeHtml(proc.fileName)}</td>
                                <td>
                                    <span class="badge ${statusClass}">
                                        <span class="badge-dot"></span>
                                        ${statusLabel}
                                    </span>
                                </td>
                                <td class="progress-cell">
                                    <div class="progress-meta">
                                        <span>${proc.stats.processed}/${proc.stats.total}</span>
                                        <span>${pct}%</span>
                                    </div>
                                    <div class="progress-bar">
                                        <div class="progress-fill" style="width: ${pct}%"></div>
                                    </div>
                                </td>
                                <td class="tabular" style="color: var(--success); font-weight: 600;">${proc.stats.success}</td>
                                <td class="mono" style="font-size: 12px; color: var(--text-muted);">${new Date(proc.startTime).toLocaleString('id-ID')}</td>
                                <td style="text-align: right;">
                                    <a href="/user/process/${proc.processorId}" class="action-link">
                                        <span>View</span>
                                        ${icons.externalLink}
                                    </a>
                                </td>
                            </tr>`;
                        }).join('')}
                    </tbody>
                </table>
            </div>
            ` : `
            <div class="empty-state">
                ${icons.inbox}
                <p>No processes yet. Upload a .txt or .xlsx file above to start.</p>
            </div>
            `}
        </div>
    </div>

    <script>
        const fileInput = document.getElementById('fileInput');
        const fileSelected = document.getElementById('fileSelected');
        const dropzone = document.getElementById('dropzone');

        function updateFileLabel(file) {
            if (!file) {
                fileSelected.classList.remove('show');
                return;
            }
            const kb = Math.max(1, Math.round(file.size / 1024));
            fileSelected.textContent = file.name + ' (' + kb + ' KB)';
            fileSelected.classList.add('show');
        }

        fileInput.addEventListener('change', (e) => updateFileLabel(e.target.files[0]));

        ['dragenter', 'dragover'].forEach(evt => {
            dropzone.addEventListener(evt, (e) => {
                e.preventDefault();
                dropzone.classList.add('dragover');
            });
        });

        ['dragleave', 'drop'].forEach(evt => {
            dropzone.addEventListener(evt, () => {
                dropzone.classList.remove('dragover');
            });
        });
    </script>
</body>
</html>
    `;
};

module.exports = { renderUserDashboard };
