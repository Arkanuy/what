const { icons, getFontLinks, getBaseStyles, escapeHtml } = require('./shared/theme');

const renderLoginPage = (error = null) => {
    const safeError = typeof error === 'string' && error.trim() ? escapeHtml(error.trim()) : '';
    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Sign In — Gmail Bypass Console</title>
    ${getFontLinks()}
    <style>
        ${getBaseStyles()}

        body {
            display: flex;
            align-items: center;
            justify-content: center;
            min-height: 100vh;
            padding: 24px;
            background-image:
                radial-gradient(ellipse 70% 50% at 50% 0%, rgba(56, 189, 248, 0.12), transparent 65%),
                radial-gradient(ellipse 40% 40% at 80% 100%, rgba(16, 185, 129, 0.06), transparent 60%);
        }

        .auth-shell {
            width: 100%;
            max-width: 400px;
            animation: fadeSlide 0.35s cubic-bezier(0.16, 1, 0.3, 1);
        }

        .auth-card {
            background: var(--bg-surface);
            border: 1px solid var(--border-subtle);
            border-radius: 18px;
            padding: 36px 32px;
            box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
        }

        .auth-header {
            text-align: center;
            margin-bottom: 28px;
        }

        .auth-logo {
            width: 46px;
            height: 46px;
            border-radius: 12px;
            background: var(--accent-soft);
            border: 1px solid var(--accent-border);
            color: var(--accent);
            display: inline-flex;
            align-items: center;
            justify-content: center;
            margin-bottom: 16px;
        }

        .auth-logo svg {
            width: 22px;
            height: 22px;
        }

        .auth-title {
            font-size: 22px;
            font-weight: 700;
            letter-spacing: -0.025em;
            color: var(--text-primary);
            margin-bottom: 6px;
        }

        .auth-subtitle {
            font-size: 13px;
            color: var(--text-secondary);
        }

        .input-wrap {
            position: relative;
        }

        .password-toggle {
            position: absolute;
            right: 10px;
            top: 50%;
            transform: translateY(-50%);
            background: none;
            border: none;
            color: var(--text-muted);
            cursor: pointer;
            padding: 4px 6px;
            border-radius: 6px;
            font-size: 12px;
            font-weight: 500;
            font-family: inherit;
            transition: color 0.15s ease, background 0.15s ease;
        }

        .password-toggle:hover {
            color: var(--text-primary);
            background: rgba(255, 255, 255, 0.06);
        }

        .submit-btn {
            width: 100%;
            padding: 11px 16px;
            margin-top: 6px;
            font-size: 14px;
        }

        .auth-footer {
            text-align: center;
            margin-top: 20px;
            font-size: 12px;
            color: var(--text-muted);
        }

        @media (max-width: 480px) {
            .auth-card {
                padding: 28px 22px;
            }
        }
    </style>
</head>
<body>
    <main class="auth-shell">
        <div class="auth-card">
            <div class="auth-header">
                <div class="auth-logo">${icons.shield}</div>
                <h1 class="auth-title">Sign In</h1>
                <p class="auth-subtitle">Enter your credentials to access the console</p>
            </div>
            ${safeError ? `
            <div class="alert alert-danger" role="alert">
                ${icons.alertTriangle}
                <div>${safeError}</div>
            </div>
            ` : ''}
            <form action="/login" method="POST">
                <div class="form-group">
                    <label class="form-label" for="username">Username</label>
                    <input
                        id="username"
                        type="text"
                        name="username"
                        required
                        autocomplete="username"
                        placeholder="Enter your username"
                        class="form-input"
                        autofocus
                    >
                </div>
                <div class="form-group">
                    <label class="form-label" for="password">Password</label>
                    <div class="input-wrap">
                        <input
                            id="password"
                            type="password"
                            name="password"
                            required
                            autocomplete="current-password"
                            placeholder="Enter your password"
                            class="form-input"
                            style="padding-right: 58px;"
                        >
                        <button type="button" class="password-toggle" id="togglePwdBtn" aria-label="Show password">Show</button>
                    </div>
                </div>
                <button type="submit" class="btn btn-primary submit-btn">
                    ${icons.lock}
                    <span>Sign In</span>
                </button>
            </form>
        </div>
        <p class="auth-footer">Gmail Bypass Console</p>
    </main>

    <script>
        const pwdInput = document.getElementById('password');
        const toggleBtn = document.getElementById('togglePwdBtn');
        toggleBtn.addEventListener('click', () => {
            const isHidden = pwdInput.type === 'password';
            pwdInput.type = isHidden ? 'text' : 'password';
            toggleBtn.textContent = isHidden ? 'Hide' : 'Show';
        });
    </script>
</body>
</html>
    `;
};

module.exports = { renderLoginPage };
