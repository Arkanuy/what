const { icons, getFontLinks, getBaseStyles, escapeHtml } = require('../shared/theme');

const renderUserHistory = (user, processes) => {
    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>User History — ${escapeHtml(user.username)}</title>
    <meta http-equiv="refresh" content="30">
    ${getFontLinks()}
    <style>
        ${getBaseStyles()}

        .toolbar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            flex-wrap: wrap;
            margin-bottom: 18px;
        }

        .toolbar-group {
            display: flex;
            align-items: center;
            gap: 8px;
            flex-wrap: wrap;
        }

        input[type="checkbox"].proc-checkbox {
            cursor: pointer;
            width: 16px;
            height: 16px;
            accent-color: var(--accent);
        }

        .action-links {
            display: inline-flex;
            gap: 10px;
            flex-wrap: wrap;
            justify-content: flex-end;
        }

        .action-link.success { color: var(--success); }
        .action-link.warning { color: var(--warning); }
        .action-link.violet { color: var(--violet); }
    </style>
</head>
<body>
    <nav class="nav">
        <div class="nav-content">
            <div class="nav-left">
                <div class="brand-mark">${icons.clock}</div>
                <div class="nav-title-group">
                    <div class="nav-title">User History</div>
                    <div class="nav-subtitle">${escapeHtml(user.username)}</div>
                </div>
            </div>
            <div class="nav-right">
                <span class="badge badge-neutral">${icons.refresh}<span>Auto-refresh 30s</span></span>
                <a href="/admin/user-settings/${user._id}" class="btn btn-sm">${icons.settings}<span>Settings</span></a>
                <a href="/admin" class="btn btn-sm">${icons.arrowLeft}<span>Back to Dashboard</span></a>
            </div>
        </div>
    </nav>

    <div class="container">
        <div class="card">
            <div class="toolbar">
                <div>
                    <div class="card-title">${icons.list}<span>Process Management</span></div>
                    <div class="card-subtitle">Select processes to bulk-delete or download their outputs</div>
                </div>
                <div class="toolbar-group">
                    <button type="button" id="selectAllBtn" onclick="toggleSelectAll()" class="btn btn-sm">Select All</button>
                    <button type="button" id="deleteSelectedBtn" onclick="deleteSelected()" disabled class="btn btn-danger btn-sm">
                        ${icons.trash}
                        <span>Delete Selected (<span id="selectedCount">0</span>)</span>
                    </button>
                </div>
            </div>

            ${processes.length > 0 ? `
            <div class="table-wrapper">
                <table>
                    <thead>
                        <tr>
                            <th style="width: 44px;"></th>
                            <th>Processor ID</th>
                            <th>File</th>
                            <th>Status</th>
                            <th>Progress</th>
                            <th>Success</th>
                            <th>Start Time</th>
                            <th style="text-align: right;">Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${processes.map(proc => {
                            const badgeClass = proc.status === 'completed' ? 'badge-success'
                                : proc.status === 'running' ? 'badge-warning'
                                : proc.status === 'queue' ? 'badge-info'
                                : proc.status === 'canceled' ? 'badge-danger' : 'badge-neutral';
                            return `
                            <tr data-id="${escapeHtml(proc.processorId)}">
                                <td><input type="checkbox" class="proc-checkbox" value="${escapeHtml(proc.processorId)}" onchange="updateCount()"></td>
                                <td class="mono" style="color: var(--text-primary);">${escapeHtml(proc.processorId.substring(0, 8))}</td>
                                <td style="color: var(--text-primary); font-weight: 500;">${escapeHtml(proc.fileName)}</td>
                                <td>
                                    <span class="badge ${badgeClass}">
                                        <span class="badge-dot"></span>
                                        ${proc.status.charAt(0).toUpperCase() + proc.status.slice(1)}
                                    </span>
                                </td>
                                <td class="mono" style="font-size: 12.5px;">${proc.stats.processed}/${proc.stats.total}</td>
                                <td class="tabular" style="color: var(--success); font-weight: 600;">${proc.stats.success}</td>
                                <td class="mono" style="font-size: 12px; color: var(--text-muted);">${new Date(proc.startTime).toLocaleString('id-ID')}</td>
                                <td style="text-align: right;">
                                    <div class="action-links">
                                        <a href="/admin/process/${proc.processorId}" class="action-link">View</a>
                                        ${proc.successEmails && proc.successEmails.length > 0 ? `<a href="/admin/download-success/${proc.processorId}" class="action-link success">Success</a>` : ''}
                                        ${proc.alreadyConnectedEmails && proc.alreadyConnectedEmails.length > 0 ? `<a href="/admin/download-connected/${proc.processorId}" class="action-link warning">Connected</a>` : ''}
                                        ${proc.alreadyInDatabaseEmails && proc.alreadyInDatabaseEmails.length > 0 ? `<a href="/admin/download-database/${proc.processorId}" class="action-link violet">Database</a>` : ''}
                                    </div>
                                </td>
                            </tr>`;
                        }).join('')}
                    </tbody>
                </table>
            </div>
            ` : `
            <div class="empty-state">
                ${icons.inbox}
                <p>No processes found for this user.</p>
            </div>
            `}
        </div>
    </div>

    <script>
        let allSelected = false;

        function getCheckboxes() {
            return document.querySelectorAll('.proc-checkbox');
        }

        function updateCount() {
            const checked = document.querySelectorAll('.proc-checkbox:checked').length;
            document.getElementById('selectedCount').textContent = checked;
            document.getElementById('deleteSelectedBtn').disabled = checked === 0;
            const total = getCheckboxes().length;
            allSelected = checked === total && total > 0;
            document.getElementById('selectAllBtn').textContent = allSelected ? 'Deselect All' : 'Select All';
        }

        function toggleSelectAll() {
            const checkboxes = getCheckboxes();
            allSelected = !allSelected;
            checkboxes.forEach(cb => cb.checked = allSelected);
            updateCount();
        }

        async function deleteSelected() {
            const checked = [...document.querySelectorAll('.proc-checkbox:checked')].map(cb => cb.value);
            if (checked.length === 0) return;
            if (!confirm('Delete ' + checked.length + ' selected process(es)? This cannot be undone.')) return;

            const btn = document.getElementById('deleteSelectedBtn');
            btn.disabled = true;
            const originalHTML = btn.innerHTML;
            btn.textContent = 'Deleting...';

            try {
                const res = await fetch('/admin/delete-processors', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ processorIds: checked })
                });
                const data = await res.json();
                if (data.success) {
                    alert(data.message);
                    location.reload();
                } else {
                    alert('Failed: ' + data.message);
                    btn.innerHTML = originalHTML;
                    btn.disabled = false;
                    updateCount();
                }
            } catch (e) {
                alert('Error: ' + e.message);
                btn.innerHTML = originalHTML;
                btn.disabled = false;
                updateCount();
            }
        }
    </script>
</body>
</html>
    `;
};

module.exports = { renderUserHistory };
