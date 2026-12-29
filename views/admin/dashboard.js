const { icons, getFontLinks, getBaseStyles, escapeHtml } = require('../shared/theme');

const renderAdminDashboard = (username, users, processes, successBatches, settings) => {
    const totalProcesses = processes.length;
    const completedProcesses = processes.filter(p => p.status === 'completed').length;
    const processingNow = processes.filter(p => p.status === 'running' || p.status === 'queue').length;
    const totalUsers = users.length;

    const changedBatches = (successBatches || []).filter(b => b.batchType === 'password_changed');
    const unchangedBatches = (successBatches || []).filter(b => b.batchType === 'password_unchanged');

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Admin Console — Gmail Bypass System</title>
    ${getFontLinks()}
    <style>
        ${getBaseStyles()}

        .status-box {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            padding: 16px;
            background: var(--bg-elevated);
            border: 1px solid var(--border-subtle);
            border-radius: var(--radius-md);
            margin-bottom: 14px;
        }

        .status-box-info h4 {
            font-size: 14px;
            font-weight: 600;
            color: var(--text-primary);
            margin-bottom: 3px;
        }

        .status-box-info p {
            font-size: 12.5px;
            color: var(--text-secondary);
        }

        .status-box-control {
            display: flex;
            align-items: center;
            gap: 10px;
            flex-shrink: 0;
        }

        .password-preview {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 12px 15px;
            background: var(--bg-input);
            border: 1px solid var(--border-subtle);
            border-radius: var(--radius-sm);
            font-size: 13px;
            color: var(--text-secondary);
        }

        .password-preview code {
            font-family: var(--font-mono);
            color: var(--text-primary);
            font-weight: 600;
            font-size: 13px;
        }

        .scroll-list {
            max-height: 420px;
            overflow-y: auto;
            padding-right: 4px;
        }

        .progress-cell {
            min-width: 128px;
        }

        .progress-meta {
            display: flex;
            justify-content: space-between;
            font-size: 11.5px;
            color: var(--text-muted);
            margin-bottom: 5px;
            font-family: var(--font-mono);
        }

        .activity-right {
            text-align: right;
            flex-shrink: 0;
        }

        .activity-success {
            font-size: 13px;
            font-weight: 600;
            color: var(--success);
            font-variant-numeric: tabular-nums;
        }

        .activity-date {
            font-size: 11.5px;
            color: var(--text-muted);
            font-family: var(--font-mono);
            margin-top: 2px;
        }
    </style>
</head>
<body>
    <nav class="nav">
        <div class="nav-content">
            <div class="nav-left">
                <div class="brand-mark">${icons.shield}</div>
                <div class="nav-title-group">
                    <div class="nav-title">Admin Console</div>
                </div>
                <div class="nav-links" style="margin-left: 8px;">
                    <a href="/admin" class="nav-link active">${icons.layoutDashboard}<span>Dashboard</span></a>
                    <a href="/admin/success-stats" class="nav-link">${icons.barChart}<span>Success Stats</span></a>
                    <a href="/admin/token-lookup" class="nav-link">${icons.key}<span>Token Lookup</span></a>
                    <a href="/admin/screening" class="nav-link">${icons.monitor}<span>Live Screening</span></a>
                </div>
            </div>
            <div class="nav-right">
                <div class="user-chip">
                    <span class="user-avatar">${escapeHtml((username || 'A').charAt(0))}</span>
                    <strong>${escapeHtml(username)}</strong>
                </div>
                <a href="/admin/token-lookup" class="btn btn-sm">
                    ${icons.key}
                    <span>Token Lookup</span>
                </a>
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
                <h1 class="page-title">System Overview</h1>
                <p class="page-desc">Manage users, monitor bypass jobs, and export completed result batches.</p>
            </div>
        </header>

        <!-- Stats Row -->
        <div class="grid-4">
            <div class="stat-card">
                <div class="stat-label"><span>Total Processes</span>${icons.list}</div>
                <div class="stat-value">${totalProcesses}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label"><span>Completed</span>${icons.checkCircle}</div>
                <div class="stat-value success">${completedProcesses}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label"><span>Processing Now</span>${icons.activity}</div>
                <div class="stat-value warning">${processingNow}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label"><span>Registered Users</span>${icons.users}</div>
                <div class="stat-value violet">${totalUsers}</div>
            </div>
        </div>

        <!-- Tabs Navigation -->
        <div class="tabs" role="tablist">
            <button type="button" class="tab-btn active" onclick="switchTab(event, 'overview')">${icons.layoutDashboard}<span>Overview</span></button>
            <button type="button" class="tab-btn" onclick="switchTab(event, 'users')">${icons.users}<span>Users</span></button>
            <button type="button" class="tab-btn" onclick="switchTab(event, 'processes')">${icons.list}<span>Processes</span></button>
            <button type="button" class="tab-btn" onclick="switchTab(event, 'batches')">${icons.package}<span>Batches</span></button>
            <button type="button" class="tab-btn" onclick="switchTab(event, 'settings')">${icons.settings}<span>Settings</span></button>
        </div>

        <!-- Overview Tab -->
        <div id="overview" class="tab-content active">
            <div class="grid-2">
                <!-- Recent Activity -->
                <div class="card">
                    <div class="card-header">
                        <div class="card-title">${icons.activity}<span>Recent Activity</span></div>
                        <span class="badge badge-neutral mono">Latest 5</span>
                    </div>
                    ${processes.slice(0, 5).length > 0 ? `
                    <div class="list-stack">
                        ${processes.slice(0, 5).map(proc => `
                            <div class="list-item">
                                <div class="list-item-content">
                                    <div class="list-item-title">
                                        <a href="/admin/process/${encodeURIComponent(proc.processorId)}" style="color: inherit; text-decoration: none;">${escapeHtml(proc.username)}</a>
                                    </div>
                                    <div class="list-item-subtitle">${escapeHtml(proc.fileName)}</div>
                                </div>
                                <div class="activity-right">
                                    <div class="activity-success">${proc.stats.success} success</div>
                                    <div class="activity-date">${new Date(proc.startTime).toLocaleDateString()}</div>
                                </div>
                            </div>
                        `).join('')}
                    </div>
                    ` : `<div class="empty-state">${icons.inbox}<p>No recent activity recorded yet.</p></div>`}
                </div>

                <!-- System Status -->
                <div class="card">
                    <div class="card-header">
                        <div class="card-title">${icons.settings}<span>System Configuration</span></div>
                    </div>
                    <div class="status-box">
                        <div class="status-box-info">
                            <h4>Auto Change Password</h4>
                            <p>Automatically update Gmail password upon successful bypass</p>
                        </div>
                        <div class="status-box-control">
                            <span id="toggleStatus" class="badge ${settings.CHANGE_PASSWORD ? 'badge-success' : 'badge-neutral'}">${settings.CHANGE_PASSWORD ? 'Enabled' : 'Disabled'}</span>
                            <label class="toggle-switch">
                                <input type="checkbox" id="changePasswordToggle" ${settings.CHANGE_PASSWORD ? 'checked' : ''} onchange="togglePassword(this)">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                    </div>
                    <div class="password-preview">
                        <span>Default New Password</span>
                        <code>${escapeHtml(settings.NEW_PASSWORD || 'Not configured')}</code>
                    </div>
                </div>
            </div>
        </div>

        <!-- Users Tab -->
        <div id="users" class="tab-content">
            <div class="grid-2">
                <!-- Create User -->
                <div class="card">
                    <div class="card-header">
                        <div class="card-title">${icons.userPlus}<span>Create New User</span></div>
                    </div>
                    <form action="/admin/create-user" method="POST">
                        <div class="form-group">
                            <label class="form-label" for="newUsername">Username</label>
                            <input id="newUsername" type="text" name="username" required placeholder="Enter username" class="form-input">
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="newUserPassword">Password</label>
                            <input id="newUserPassword" type="password" name="password" placeholder="Leave empty for auto-generated" class="form-input">
                            <span class="form-hint">If omitted, a secure random password will be generated.</span>
                        </div>
                        <button type="submit" class="btn btn-primary" style="width: 100%; padding: 10px 16px;">
                            ${icons.plus}
                            <span>Create User</span>
                        </button>
                    </form>
                </div>

                <!-- Users List -->
                <div class="card">
                    <div class="card-header">
                        <div class="card-title">${icons.users}<span>Registered Users</span></div>
                        <span class="badge badge-neutral tabular">${totalUsers}</span>
                    </div>
                    ${users.length > 0 ? `
                    <div class="list-stack scroll-list">
                        ${users.map(user => `
                            <div class="list-item">
                                <div class="list-item-content">
                                    <div class="list-item-title">${escapeHtml(user.username)}</div>
                                    <div class="list-item-subtitle mono">Joined ${new Date(user.createdAt).toLocaleDateString()}</div>
                                </div>
                                <div class="list-item-actions">
                                    <a href="/admin/user-settings/${encodeURIComponent(user._id)}" class="btn btn-sm" title="User Settings">${icons.settings}<span>Settings</span></a>
                                    <a href="/admin/user-history/${encodeURIComponent(user._id)}" class="btn btn-sm" title="Process History">${icons.clock}<span>History</span></a>
                                    <a href="/admin/user-success-emails/${encodeURIComponent(user._id)}" class="btn btn-sm" title="Success Emails">${icons.mail}<span>Emails</span></a>
                                </div>
                            </div>
                        `).join('')}
                    </div>
                    ` : `<div class="empty-state">${icons.inbox}<p>No users registered yet.</p></div>`}
                </div>
            </div>
        </div>

        <!-- Processes Tab -->
        <div id="processes" class="tab-content">
            <div class="card">
                <div class="card-header">
                    <div>
                        <div class="card-title">${icons.list}<span>All Processes</span></div>
                        <div class="card-subtitle">Showing the 20 most recent processing jobs across all users</div>
                    </div>
                    <span class="badge badge-neutral tabular">${totalProcesses} total</span>
                </div>
                ${processes.length > 0 ? `
                <div class="table-wrapper">
                    <table>
                        <thead>
                            <tr>
                                <th>Processor ID</th>
                                <th>User</th>
                                <th>File</th>
                                <th>Status</th>
                                <th>Progress</th>
                                <th>Success</th>
                                <th>Date</th>
                                <th style="text-align: right;">Action</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${processes.slice(0, 20).map(proc => {
                                const pct = proc.stats.total > 0 ? Math.round((proc.stats.processed / proc.stats.total) * 100) : 0;
                                const badgeClass = proc.status === 'completed' ? 'badge-success'
                                    : (proc.status === 'running' || proc.status === 'queue') ? 'badge-warning'
                                    : proc.status === 'canceled' ? 'badge-danger' : 'badge-info';
                                return `
                                <tr>
                                    <td class="mono" style="color: var(--text-primary);">${escapeHtml(proc.processorId.substring(0, 8))}</td>
                                    <td style="color: var(--text-primary); font-weight: 500;">${escapeHtml(proc.username)}</td>
                                    <td>${escapeHtml(proc.fileName)}</td>
                                    <td>
                                        <span class="badge ${badgeClass}">
                                            <span class="badge-dot"></span>
                                            ${escapeHtml(proc.status)}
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
                                    <td class="mono" style="font-size: 12px; color: var(--text-muted);">${new Date(proc.startTime).toLocaleDateString()}</td>
                                    <td style="text-align: right;">
                                        <a href="/admin/process/${proc.processorId}" class="action-link">
                                            <span>View</span>
                                            ${icons.externalLink}
                                        </a>
                                    </td>
                                </tr>`;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
                ` : `<div class="empty-state">${icons.inbox}<p>No processes found.</p></div>`}
            </div>
        </div>

        <!-- Batches Tab -->
        <div id="batches" class="tab-content">
            <div style="display: flex; justify-content: flex-end; margin-bottom: 18px;">
                <button type="button" onclick="createNewBatch()" class="btn btn-success">
                    ${icons.plus}
                    <span>Finish Current &amp; Create New Batches</span>
                </button>
            </div>
            <div class="grid-2">
                <!-- Password Changed Batches -->
                <div class="card">
                    <div class="card-header">
                        <div class="card-title">${icons.key}<span>Password Changed</span></div>
                        <span class="badge badge-success tabular">${changedBatches.length}</span>
                    </div>
                    ${changedBatches.length > 0 ? `
                    <div class="list-stack scroll-list">
                        ${changedBatches.map(batch => `
                            <div class="list-item">
                                <div class="list-item-content">
                                    <div class="list-item-title mono">Batch ${escapeHtml(batch.batchId)}</div>
                                    <div class="list-item-subtitle tabular">${batch.totalSuccess} success &middot; ${new Date(batch.createdAt).toLocaleDateString()}</div>
                                </div>
                                <div class="list-item-actions">
                                    <a href="/admin/download-batch/${encodeURIComponent(batch.batchId)}" class="btn btn-sm">${icons.download}<span>Download</span></a>
                                    ${batch.downloaded ? `<button type="button" data-batch-id="${escapeHtml(batch.batchId)}" onclick="deleteBatch(this.dataset.batchId)" class="btn btn-danger btn-sm">${icons.trash}<span>Delete</span></button>` : ''}
                                </div>
                            </div>
                        `).join('')}
                    </div>
                    ` : `<div class="empty-state">${icons.inbox}<p>No password-changed batches yet.</p></div>`}
                </div>

                <!-- Password Unchanged Batches -->
                <div class="card">
                    <div class="card-header">
                        <div class="card-title">${icons.unlock}<span>Password Unchanged</span></div>
                        <span class="badge badge-warning tabular">${unchangedBatches.length}</span>
                    </div>
                    ${unchangedBatches.length > 0 ? `
                    <div class="list-stack scroll-list">
                        ${unchangedBatches.map(batch => `
                            <div class="list-item">
                                <div class="list-item-content">
                                    <div class="list-item-title mono">Batch ${escapeHtml(batch.batchId)}</div>
                                    <div class="list-item-subtitle tabular">${batch.totalSuccess} success &middot; ${new Date(batch.createdAt).toLocaleDateString()}</div>
                                </div>
                                <div class="list-item-actions">
                                    <a href="/admin/download-batch/${encodeURIComponent(batch.batchId)}" class="btn btn-sm">${icons.download}<span>Download</span></a>
                                    ${batch.downloaded ? `<button type="button" data-batch-id="${escapeHtml(batch.batchId)}" onclick="deleteBatch(this.dataset.batchId)" class="btn btn-danger btn-sm">${icons.trash}<span>Delete</span></button>` : ''}
                                </div>
                            </div>
                        `).join('')}
                    </div>
                    ` : `<div class="empty-state">${icons.inbox}<p>No password-unchanged batches yet.</p></div>`}
                </div>
            </div>
        </div>

        <!-- Settings Tab -->
        <div id="settings" class="tab-content">
            <div class="grid-2">
                <div class="card">
                    <div class="card-header">
                        <div class="card-title">${icons.trash}<span>Delete Processes by Date Range</span></div>
                    </div>
                    <div class="alert alert-warning">
                        ${icons.alertTriangle}
                        <div><strong>Destructive action:</strong> Permanently removes all matching process records. This cannot be undone.</div>
                    </div>
                    <form id="deleteByDateForm">
                        <div class="form-group">
                            <label class="form-label" for="startDate">Start Date</label>
                            <input type="date" id="startDate" required class="form-input">
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="endDate">End Date</label>
                            <input type="date" id="endDate" required class="form-input">
                        </div>
                        <button type="submit" class="btn btn-danger-solid" style="width: 100%; padding: 10px 16px;">
                            ${icons.trash}
                            <span>Delete Matching Processes</span>
                        </button>
                    </form>
                </div>
            </div>
        </div>
    </div>

    <script>
        function switchTab(event, tabName) {
            event.preventDefault();
            document.querySelectorAll('.tab-content').forEach(tab => tab.classList.remove('active'));
            document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
            document.getElementById(tabName).classList.add('active');
            event.currentTarget.classList.add('active');
        }

        async function togglePassword(checkbox) {
            const enabled = checkbox.checked;
            const statusText = document.getElementById('toggleStatus');
            try {
                const response = await fetch('/admin/toggle-change-password', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ enabled })
                });
                const result = await response.json();
                if (result.success) {
                    statusText.textContent = enabled ? 'Enabled' : 'Disabled';
                    statusText.className = 'badge ' + (enabled ? 'badge-success' : 'badge-neutral');
                } else {
                    checkbox.checked = !enabled;
                    statusText.textContent = !enabled ? 'Enabled' : 'Disabled';
                    statusText.className = 'badge ' + (!enabled ? 'badge-success' : 'badge-neutral');
                }
            } catch (error) {
                checkbox.checked = !enabled;
            }
        }

        async function createNewBatch() {
            if (!confirm('Finish current batch and create new ones?')) return;
            try {
                const response = await fetch('/admin/create-new-batch', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' }
                });
                const result = await response.json();
                if (result.success) location.reload();
            } catch (error) {
                alert('Error creating batch');
            }
        }

        async function deleteBatch(batchId) {
            if (!confirm('Delete batch ' + batchId + '?')) return;
            try {
                const response = await fetch('/admin/delete-batch/' + batchId, {
                    method: 'DELETE'
                });
                const result = await response.json();
                if (result.success) location.reload();
            } catch (error) {
                alert('Error deleting batch');
            }
        }

        document.getElementById('deleteByDateForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const startDate = document.getElementById('startDate').value;
            const endDate = document.getElementById('endDate').value;
            if (!confirm('Delete all processes from ' + startDate + ' to ' + endDate + '?')) return;
            try {
                const response = await fetch('/admin/delete-by-date', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ startDate, endDate })
                });
                const result = await response.json();
                if (result.success) location.reload();
            } catch (error) {
                alert('Error deleting processes');
            }
        });
    </script>
</body>
</html>
    `;
};

module.exports = { renderAdminDashboard };
