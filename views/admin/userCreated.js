const { icons, getFontLinks, getBaseStyles, escapeHtml, safeJson } = require('../shared/theme');

const renderUserCreated = (username, password) => {
    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>User Created — Admin Console</title>
    ${getFontLinks()}
    <style>
        ${getBaseStyles()}

        .center-shell {
            max-width: 520px;
            margin: 48px auto;
            padding: 0 20px;
        }

        .success-badge-icon {
            width: 48px;
            height: 48px;
            border-radius: 12px;
            background: var(--success-soft);
            border: 1px solid var(--success-border);
            color: var(--success);
            display: inline-flex;
            align-items: center;
            justify-content: center;
            margin-bottom: 18px;
        }

        .success-badge-icon svg {
            width: 24px;
            height: 24px;
        }

        .credential-box {
            background: var(--bg-input);
            border: 1px solid var(--border-subtle);
            border-radius: var(--radius-md);
            padding: 14px 16px;
            margin-bottom: 12px;
        }

        .credential-label {
            font-size: 11px;
            font-weight: 600;
            color: var(--text-muted);
            text-transform: uppercase;
            letter-spacing: 0.05em;
            margin-bottom: 6px;
            display: block;
        }

        .credential-value {
            font-family: var(--font-mono);
            font-size: 15px;
            color: var(--text-primary);
            word-break: break-all;
            font-weight: 600;
        }

        .action-stack {
            display: flex;
            flex-direction: column;
            gap: 10px;
            margin-top: 22px;
        }
    </style>
</head>
<body>
    <nav class="nav">
        <div class="nav-content">
            <div class="nav-left">
                <div class="brand-mark">${icons.shield}</div>
                <div class="nav-title">Admin Console</div>
            </div>
            <div class="nav-right">
                <a href="/admin" class="btn btn-sm">
                    ${icons.arrowLeft}
                    <span>Back to Dashboard</span>
                </a>
            </div>
        </div>
    </nav>

    <div class="center-shell">
        <div class="card" style="padding: 32px;">
            <div class="success-badge-icon">${icons.checkCircle}</div>
            <h1 style="font-size: 22px; font-weight: 700; letter-spacing: -0.02em; margin-bottom: 6px;">User Created Successfully</h1>
            <p style="font-size: 13.5px; color: var(--text-secondary); margin-bottom: 20px;">Share these credentials securely with the new user.</p>

            <div class="alert alert-warning">
                ${icons.alertTriangle}
                <div>Save these credentials now. For security, the plaintext password will not be displayed again.</div>
            </div>

            <div class="credential-box">
                <span class="credential-label">Username</span>
                <div class="credential-value">${escapeHtml(username)}</div>
            </div>

            <div class="credential-box">
                <span class="credential-label">Password</span>
                <div class="credential-value">${escapeHtml(password)}</div>
            </div>

            <div class="action-stack">
                <button type="button" id="copyBtn" onclick="copyCredentials()" class="btn btn-primary" style="width: 100%; padding: 11px 16px;">
                    ${icons.copy}
                    <span id="copyBtnText">Copy Credentials</span>
                </button>
                <a href="/admin" class="btn" style="width: 100%; padding: 11px 16px;">
                    ${icons.arrowLeft}
                    <span>Return to Dashboard</span>
                </a>
            </div>
        </div>
    </div>

    <script>
        function copyCredentials() {
            const text = 'Username: ' + ${safeJson(username)} + '\\nPassword: ' + ${safeJson(password)};
            const btnText = document.getElementById('copyBtnText');
            navigator.clipboard.writeText(text).then(() => {
                btnText.textContent = 'Copied to Clipboard';
                setTimeout(() => { btnText.textContent = 'Copy Credentials'; }, 2000);
            }).catch(() => {
                alert('Failed to copy credentials');
            });
        }
    </script>
</body>
</html>
    `;
};

module.exports = { renderUserCreated };
