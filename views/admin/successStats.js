const { icons, getFontLinks, getBaseStyles, escapeHtml } = require('../shared/theme');

const renderSuccessStats = (users, statsMap, summary = {}) => {
    const rows = users.map(user => {
        const stat = statsMap[user._id.toString()] || {
            totalSuccess: 0,
            totalProcesses: 0,
            totalChangedPass: 0,
            totalUnchangedPass: 0
        };
        const currentChangedPass = user.changedPassCount || 0;
        const currentUnchangedPass = user.unchangedPassCount || 0;

        return `
        <tr>
            <td style="color: var(--text-primary); font-weight: 600;">${escapeHtml(user.username)}</td>
            <td class="tabular" style="text-align: center; color: var(--success); font-weight: 600;">${user.successMailCount || 0}</td>
            <td class="tabular" style="text-align: center; color: var(--accent);">${currentChangedPass}</td>
            <td class="tabular" style="text-align: center; color: var(--warning);">${currentUnchangedPass}</td>
            <td class="tabular" style="text-align: center;">${stat.totalSuccess}</td>
            <td class="tabular" style="text-align: center;">${stat.totalProcesses}</td>
            <td style="text-align: center;">
                <span class="badge ${user.canDownloadSuccess ? 'badge-success' : 'badge-danger'}">
                    <span class="badge-dot"></span>
                    ${user.canDownloadSuccess ? 'Allowed' : 'Revoked'}
                </span>
            </td>
            <td style="text-align: right;">
                <div style="display: inline-flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end;">
                    <button type="button" data-user-id="${escapeHtml(user._id)}" data-username="${escapeHtml(user.username)}" onclick="resetCount(this.dataset.userId, this.dataset.username)" class="btn btn-sm">Reset</button>
                    <button type="button" data-user-id="${escapeHtml(user._id)}" data-username="${escapeHtml(user.username)}" onclick="resetPassStatsCount(this.dataset.userId, this.dataset.username)" class="btn btn-sm">Reset Pass</button>
                </div>
            </td>
        </tr>`;
    }).join('');

    const totalSuccess = users.reduce((sum, u) => sum + (u.successMailCount || 0), 0);
    const totalAccountsCurrent = summary.totalAccountsCurrent || 0;
    const totalChangedPassCurrent = summary.totalChangedPassCurrent || 0;
    const totalUnchangedPassCurrent = summary.totalUnchangedPassCurrent || 0;
    const totalAccountsDb = summary.totalAccountsDb || 0;

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Success Stats — Admin Console</title>
    ${getFontLinks()}
    <style>
        ${getBaseStyles()}
    </style>
</head>
<body>
    <nav class="nav">
        <div class="nav-content">
            <div class="nav-left">
                <div class="brand-mark">${icons.barChart}</div>
                <div class="nav-title-group">
                    <div class="nav-title">Success Statistics</div>
                </div>
                <div class="nav-links" style="margin-left: 8px;">
                    <a href="/admin" class="nav-link">${icons.layoutDashboard}<span>Dashboard</span></a>
                    <a href="/admin/success-stats" class="nav-link active">${icons.barChart}<span>Success Stats</span></a>
                    <a href="/admin/screening" class="nav-link">${icons.monitor}<span>Live Screening</span></a>
                </div>
            </div>
            <div class="nav-right">
                <a href="/admin" class="btn btn-sm">
                    ${icons.arrowLeft}
                    <span>Back to Dashboard</span>
                </a>
            </div>
        </div>
    </nav>

    <div class="container">
        <header class="page-header">
            <div>
                <h1 class="page-title">User Success Metrics</h1>
                <p class="page-desc">Live counters for successful bypasses, password changes, and database totals.</p>
            </div>
        </header>

        <!-- Stats Overview -->
        <div class="grid-6">
            <div class="stat-card">
                <div class="stat-label"><span>Users Tracked</span></div>
                <div class="stat-value">${users.length}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label"><span>Success Mails</span></div>
                <div class="stat-value success">${totalSuccess}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label"><span>Accounts Current</span></div>
                <div class="stat-value">${totalAccountsCurrent}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label"><span>Changed Pass</span></div>
                <div class="stat-value accent">${totalChangedPassCurrent}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label"><span>Unchanged Pass</span></div>
                <div class="stat-value warning">${totalUnchangedPassCurrent}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label"><span>Accounts DB</span></div>
                <div class="stat-value violet">${totalAccountsDb}</div>
            </div>
        </div>

        <!-- User Stats Table -->
        <div class="card" style="margin-bottom: 20px;">
            <div class="card-header">
                <div class="card-title">${icons.users}<span>Per-User Breakdown</span></div>
                <span class="badge badge-neutral tabular">${users.length} users</span>
            </div>
            ${users.length > 0 ? `
            <div class="table-wrapper">
                <table>
                    <thead>
                        <tr>
                            <th>Username</th>
                            <th style="text-align: center;">Success Count</th>
                            <th style="text-align: center;">Changed Pass</th>
                            <th style="text-align: center;">Unchanged Pass</th>
                            <th style="text-align: center;">DB Total</th>
                            <th style="text-align: center;">Processes</th>
                            <th style="text-align: center;">Download</th>
                            <th style="text-align: right;">Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows}
                    </tbody>
                </table>
            </div>
            ` : `<div class="empty-state">${icons.inbox}<p>No users found.</p></div>`}
        </div>

        <!-- Legend -->
        <div class="alert alert-info" style="margin-bottom: 0;">
            ${icons.info}
            <div>
                <strong>Metric Legend:</strong> Success Count is the live counter. Changed Pass tracks accounts that completed a password change, while Unchanged Pass covers the remaining successful accounts.
            </div>
        </div>
    </div>

    <script>
        async function resetCount(userId, username) {
            if (!confirm('Reset success count for "' + username + '"? This cannot be undone.')) return;
            try {
                const response = await fetch('/admin/reset-success-count', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ userId })
                });
                const result = await response.json();
                if (result.success) {
                    alert(result.message);
                    location.reload();
                } else {
                    alert('Error: ' + result.message);
                }
            } catch (error) {
                alert('Error resetting count');
            }
        }

        async function resetPassStatsCount(userId, username) {
            if (!confirm('Reset changed/unchanged pass counters for "' + username + '"?')) return;
            try {
                const response = await fetch('/admin/reset-pass-stats-count', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ userId })
                });
                const result = await response.json();
                if (result.success) {
                    alert(result.message);
                    location.reload();
                } else {
                    alert('Error: ' + result.message);
                }
            } catch (error) {
                alert('Error resetting pass stats count');
            }
        }
    </script>
</body>
</html>
    `;
};

module.exports = { renderSuccessStats };
