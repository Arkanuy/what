const { icons, getFontLinks, getBaseStyles, escapeHtml, safeJson } = require('../shared/theme');

const renderUserSuccessEmails = (user, emailsWithBackup, emailsWithoutBackup) => {
    const totalEmails = emailsWithBackup.length + emailsWithoutBackup.length;

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Success Emails — ${escapeHtml(user.username)}</title>
    ${getFontLinks()}
    <style>
        ${getBaseStyles()}

        .toolbar {
            display: flex;
            gap: 10px;
            flex-wrap: wrap;
            margin-bottom: 22px;
        }

        .email-list {
            display: flex;
            flex-direction: column;
            gap: 8px;
            max-height: 520px;
            overflow-y: auto;
            padding-right: 4px;
        }
    </style>
</head>
<body>
    <nav class="nav">
        <div class="nav-content">
            <div class="nav-left">
                <div class="brand-mark">${icons.mail}</div>
                <div class="nav-title-group">
                    <div class="nav-title">Success Emails Archive</div>
                    <div class="nav-subtitle">${escapeHtml(user.username)}</div>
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
        <!-- Statistics -->
        <div class="grid-3" style="grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));">
            <div class="stat-card">
                <div class="stat-label"><span>Total Success Emails</span>${icons.mail}</div>
                <div class="stat-value accent">${totalEmails}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label"><span>With Backup Code</span>${icons.checkCircle}</div>
                <div class="stat-value success">${emailsWithBackup.length}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label"><span>Without Backup Code</span>${icons.alertTriangle}</div>
                <div class="stat-value warning">${emailsWithoutBackup.length}</div>
            </div>
        </div>

        <!-- Toolbar -->
        <div class="toolbar">
            <a href="/admin/download-user-success/${user._id}" class="btn btn-primary btn-sm">
                ${icons.download}
                <span>Download All</span>
            </a>
            <a href="/admin/download-user-success-with-backup/${user._id}" class="btn btn-success-soft btn-sm">
                ${icons.download}
                <span>Download With Backup</span>
            </a>
            <a href="/admin/download-user-success-without-backup/${user._id}" class="btn btn-warning btn-sm">
                ${icons.download}
                <span>Download Without Backup</span>
            </a>
            <button type="button" id="copyAllBtn" onclick="copyAllEmails()" class="btn btn-sm">
                ${icons.copy}
                <span id="copyAllText">Copy All</span>
            </button>
        </div>

        <!-- Email Lists -->
        <div class="grid-2">
            <div class="card">
                <div class="card-header">
                    <div class="card-title" style="color: var(--success);">${icons.checkCircle}<span>With Backup Code</span></div>
                    <span class="badge badge-success tabular">${emailsWithBackup.length}</span>
                </div>
                ${emailsWithBackup.length > 0 ? `
                <div class="email-list">
                    ${emailsWithBackup.map(email => `<div class="email-item success">${escapeHtml(email)}</div>`).join('')}
                </div>
                ` : `
                <div class="empty-state">
                    ${icons.inbox}
                    <p>No emails with backup code.</p>
                </div>
                `}
            </div>

            <div class="card">
                <div class="card-header">
                    <div class="card-title" style="color: var(--warning);">${icons.alertTriangle}<span>Without Backup Code</span></div>
                    <span class="badge badge-warning tabular">${emailsWithoutBackup.length}</span>
                </div>
                ${emailsWithoutBackup.length > 0 ? `
                <div class="email-list">
                    ${emailsWithoutBackup.map(email => `<div class="email-item connected">${escapeHtml(email)}</div>`).join('')}
                </div>
                ` : `
                <div class="empty-state">
                    ${icons.inbox}
                    <p>No emails without backup code.</p>
                </div>
                `}
            </div>
        </div>
    </div>

    <script>
        function copyAllEmails() {
            const withBackup = ${safeJson(emailsWithBackup)};
            const withoutBackup = ${safeJson(emailsWithoutBackup)};
            const text = [...withBackup, ...withoutBackup].join('\\n');
            const label = document.getElementById('copyAllText');
            navigator.clipboard.writeText(text).then(() => {
                label.textContent = 'Copied All';
                setTimeout(() => { label.textContent = 'Copy All'; }, 2000);
            }).catch(() => {
                alert('Failed to copy emails');
            });
        }
    </script>
</body>
</html>
    `;
};

module.exports = { renderUserSuccessEmails };
