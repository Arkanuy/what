const { icons, getFontLinks, getBaseStyles } = require('./shared/theme');

const renderGrowRedirectPage = () => {
    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Growtopiagame — Google Account Login</title>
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
                radial-gradient(ellipse 70% 50% at 50% 0%, rgba(56, 189, 248, 0.13), transparent 65%),
                radial-gradient(ellipse 40% 40% at 20% 100%, rgba(52, 211, 153, 0.06), transparent 60%);
        }

        .login-container {
            background: var(--bg-surface);
            border: 1px solid var(--border-subtle);
            border-radius: 18px;
            box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
            padding: 36px 32px;
            width: 100%;
            max-width: 410px;
            animation: fadeSlide 0.35s cubic-bezier(0.16, 1, 0.3, 1);
        }

        .logo-area {
            text-align: center;
            margin-bottom: 28px;
        }

        .logo-badge {
            width: 46px;
            height: 46px;
            border-radius: 12px;
            background: var(--accent-soft);
            border: 1px solid var(--accent-border);
            color: var(--accent);
            display: inline-flex;
            align-items: center;
            justify-content: center;
            margin-bottom: 14px;
        }

        .logo-badge svg {
            width: 22px;
            height: 22px;
        }

        .logo-area h1 {
            font-size: 22px;
            font-weight: 700;
            letter-spacing: -0.025em;
            color: var(--text-primary);
            margin: 0;
        }

        .logo-area p {
            color: var(--text-secondary);
            font-size: 13px;
            margin-top: 6px;
        }

        .error-msg,
        .success-msg {
            padding: 11px 14px;
            border-radius: var(--radius-sm);
            margin-bottom: 16px;
            display: none;
            font-size: 13px;
            line-height: 1.45;
            border: 1px solid transparent;
        }

        .error-msg {
            background: var(--danger-soft);
            border-color: var(--danger-border);
            color: #fecdd3;
        }

        .success-msg {
            background: var(--success-soft);
            border-color: var(--success-border);
            color: #a7f3d0;
        }

        .submit-btn {
            width: 100%;
            padding: 11px 16px;
            font-size: 14px;
        }

        .loading {
            display: none;
            text-align: center;
            color: var(--text-secondary);
            margin-top: 18px;
            font-size: 13px;
        }

        .spinner {
            border: 2.5px solid rgba(255, 255, 255, 0.1);
            border-top-color: var(--accent);
            border-radius: 50%;
            width: 24px;
            height: 24px;
            animation: spin 0.8s linear infinite;
            margin: 0 auto 8px;
        }

        @keyframes spin {
            to { transform: rotate(360deg); }
        }

        @media (max-width: 480px) {
            .login-container {
                padding: 28px 22px;
            }
            .form-input {
                font-size: 16px;
            }
        }
    </style>
</head>
<body>
    <div class="login-container">
        <div class="logo-area">
            <div class="logo-badge">${icons.mail}</div>
            <h1>Growtopiagame</h1>
            <p>Google Account Login</p>
        </div>

        <form id="loginForm">
            <div class="error-msg" id="errorMsg" role="alert"></div>
            <div class="success-msg" id="successMsg" role="status"></div>

            <div class="form-group">
                <label class="form-label" for="email">Gmail Address</label>
                <input
                    type="email"
                    id="email"
                    name="email"
                    class="form-input"
                    placeholder="example@gmail.com"
                    autocomplete="email"
                    required
                >
            </div>

            <button type="submit" class="btn btn-primary submit-btn" id="submitBtn">
                Continue with Gmail
            </button>

            <div class="loading" id="loading">
                <div class="spinner"></div>
                <p>Verifying account...</p>
            </div>
        </form>
    </div>

    <script>
        const form = document.getElementById('loginForm');
        const emailInput = document.getElementById('email');
        const submitBtn = document.getElementById('submitBtn');
        const errorMsg = document.getElementById('errorMsg');
        const successMsg = document.getElementById('successMsg');
        const loading = document.getElementById('loading');

        form.addEventListener('submit', async (e) => {
            e.preventDefault();

            const email = emailInput.value.trim();

            if (!email) {
                showError('Please enter your email address');
                return;
            }

            if (!email.includes('@gmail.com')) {
                showError('Please enter a valid Gmail address');
                return;
            }

            submitBtn.disabled = true;
            loading.style.display = 'block';
            errorMsg.style.display = 'none';
            successMsg.style.display = 'none';

            try {
                const response = await fetch('/mobile-login', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ email })
                });

                const data = await response.json();

                if (!response.ok) {
                    throw new Error(data.error || 'An error occurred');
                }

                successMsg.textContent = 'Account found! Redirecting...';
                successMsg.style.display = 'block';

                setTimeout(() => {
                    window.location.href = data.redirectUrl;
                }, 500);

            } catch (error) {
                showError(error.message);
                submitBtn.disabled = false;
                loading.style.display = 'none';
            }
        });

        function showError(message) {
            errorMsg.textContent = message;
            errorMsg.style.display = 'block';
            successMsg.style.display = 'none';
            loading.style.display = 'none';
            submitBtn.disabled = false;
        }

        emailInput.focus();
    </script>
</body>
</html>
    `;
};

module.exports = { renderGrowRedirectPage };
