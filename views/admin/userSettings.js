const { icons, getFontLinks, getBaseStyles, escapeHtml } = require('../shared/theme');

const renderUserSettings = (user) => {
    const isEnabled = Boolean(user.customSettings && user.customSettings.enabled);
    const isChangePwd = !user.customSettings || user.customSettings.changePassword !== false;

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>User Settings — ${escapeHtml(user.username)}</title>
    ${getFontLinks()}
    <style>
        ${getBaseStyles()}

        .settings-card {
            max-width: 640px;
        }

        .settings-section {
            padding: 18px 0;
            border-bottom: 1px solid var(--border-subtle);
        }

        .settings-section:first-of-type {
            padding-top: 0;
        }

        .settings-section:last-of-type {
            border-bottom: none;
            padding-bottom: 0;
        }

        .setting-row {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 16px;
        }

        .setting-info h3 {
            font-size: 14.5px;
            font-weight: 600;
            color: var(--text-primary);
            margin-bottom: 3px;
        }

        .setting-info p {
            font-size: 13px;
            color: var(--text-secondary);
        }

        .setting-control {
            display: flex;
            align-items: center;
            gap: 10px;
            flex-shrink: 0;
        }

        .custom-settings-content {
            margin-top: 16px;
            padding-top: 16px;
            border-top: 1px solid var(--border-subtle);
        }

        .button-group {
            display: flex;
            gap: 10px;
            justify-content: flex-end;
            margin-top: 22px;
            padding-top: 18px;
            border-top: 1px solid var(--border-subtle);
        }

        .status-message {
            margin-top: 16px;
            padding: 12px 14px;
            border-radius: var(--radius-sm);
            font-size: 13px;
            display: none;
            border: 1px solid transparent;
        }

        .status-message.success {
            background: var(--success-soft);
            border-color: var(--success-border);
            color: #a7f3d0;
        }

        .status-message.error {
            background: var(--danger-soft);
            border-color: var(--danger-border);
            color: #fecdd3;
        }

        .status-message.show {
            display: block;
        }

        @media (max-width: 640px) {
            .button-group {
                flex-direction: column-reverse;
            }
            .button-group .btn {
                width: 100%;
            }
        }
    </style>
</head>
<body>
    <nav class="nav">
        <div class="nav-content">
            <div class="nav-left">
                <div class="brand-mark">${icons.settings}</div>
                <div class="nav-title-group">
                    <div class="nav-title">User Settings</div>
                    <div class="nav-subtitle">${escapeHtml(user.username)}</div>
                </div>
            </div>
            <div class="nav-right">
                <a href="/admin" class="btn btn-sm">${icons.arrowLeft}<span>Back to Dashboard</span></a>
                <a href="/logout" class="btn btn-danger btn-sm">${icons.logOut}<span>Logout</span></a>
            </div>
        </div>
    </nav>

    <div class="container">
        <div class="card settings-card">
            <div class="alert alert-info">
                ${icons.info}
                <div>When custom settings are enabled, this user overrides the global system configuration.</div>
            </div>

            <form id="userSettingsForm">
                <input type="hidden" name="userId" value="${user._id}">

                <!-- Enable Custom Settings -->
                <div class="settings-section">
                    <div class="setting-row">
                        <div class="setting-info">
                            <h3>Enable Custom Settings</h3>
                            <p>Apply per-user overrides instead of global defaults</p>
                        </div>
                        <div class="setting-control">
                            <span class="badge ${isEnabled ? 'badge-success' : 'badge-neutral'}" id="enabledStatus">${isEnabled ? 'ON' : 'OFF'}</span>
                            <label class="toggle-switch">
                                <input type="checkbox" id="enabledToggle" name="enabled" ${isEnabled ? 'checked' : ''}>
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                    </div>
                </div>

                <!-- Custom Settings Panel -->
                <div id="customSettingsPanel" class="${isEnabled ? '' : 'opacity-50 pointer-events-none'}" style="transition: opacity 0.2s ease;">
                    <div class="settings-section">
                        <div class="setting-row">
                            <div class="setting-info">
                                <h3>Auto Change Password</h3>
                                <p>Automatically change account passwords during bypass runs</p>
                            </div>
                            <div class="setting-control">
                                <span class="badge ${isChangePwd ? 'badge-success' : 'badge-neutral'}" id="changePasswordStatus">${isChangePwd ? 'ON' : 'OFF'}</span>
                                <label class="toggle-switch">
                                    <input type="checkbox" id="changePasswordToggle" name="changePassword" ${isChangePwd ? 'checked' : ''}>
                                    <span class="toggle-slider"></span>
                                </label>
                            </div>
                        </div>

                        <div id="newPasswordField" class="${isChangePwd ? '' : 'hidden'} custom-settings-content">
                            <div class="form-group" style="margin-bottom: 0;">
                                <label class="form-label" for="newPasswordInput">New Password</label>
                                <input
                                    type="text"
                                    id="newPasswordInput"
                                    name="newPassword"
                                    value="${escapeHtml(user.customSettings && user.customSettings.newPassword ? user.customSettings.newPassword : '')}"
                                    placeholder="Enter custom new password"
                                    class="form-input mono"
                                >
                                <span class="form-hint">Leave empty to fall back to the system default password.</span>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Buttons -->
                <div class="button-group">
                    <a href="/admin" class="btn">Cancel</a>
                    <button type="submit" class="btn btn-primary">
                        ${icons.check}
                        <span>Save Settings</span>
                    </button>
                </div>

                <!-- Status Message -->
                <div id="statusMessage" class="status-message" role="status"></div>
            </form>
        </div>
    </div>

    <script>
        const enabledToggle = document.getElementById('enabledToggle');
        const enabledStatus = document.getElementById('enabledStatus');
        const customSettingsPanel = document.getElementById('customSettingsPanel');
        const changePasswordToggle = document.getElementById('changePasswordToggle');
        const changePasswordStatus = document.getElementById('changePasswordStatus');
        const newPasswordField = document.getElementById('newPasswordField');

        enabledToggle.addEventListener('change', (e) => {
            const on = e.target.checked;
            enabledStatus.textContent = on ? 'ON' : 'OFF';
            enabledStatus.className = 'badge ' + (on ? 'badge-success' : 'badge-neutral');
            customSettingsPanel.classList.toggle('opacity-50', !on);
            customSettingsPanel.classList.toggle('pointer-events-none', !on);
        });

        changePasswordToggle.addEventListener('change', (e) => {
            const on = e.target.checked;
            changePasswordStatus.textContent = on ? 'ON' : 'OFF';
            changePasswordStatus.className = 'badge ' + (on ? 'badge-success' : 'badge-neutral');
            newPasswordField.classList.toggle('hidden', !on);
        });

        document.getElementById('userSettingsForm').addEventListener('submit', async (e) => {
            e.preventDefault();

            const formData = {
                userId: document.querySelector('input[name="userId"]').value,
                enabled: enabledToggle.checked,
                changePassword: changePasswordToggle.checked,
                newPassword: document.getElementById('newPasswordInput').value
            };

            try {
                const response = await fetch('/admin/user-settings', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(formData)
                });

                const result = await response.json();
                const statusMsg = document.getElementById('statusMessage');

                if (result.success) {
                    statusMsg.className = 'status-message success show';
                    statusMsg.textContent = result.message;
                    setTimeout(() => { window.location.href = '/admin'; }, 1500);
                } else {
                    statusMsg.className = 'status-message error show';
                    statusMsg.textContent = result.message;
                }
            } catch (error) {
                const statusMsg = document.getElementById('statusMessage');
                statusMsg.className = 'status-message error show';
                statusMsg.textContent = 'Error: ' + error.message;
            }
        });
    </script>
</body>
</html>
    `;
};

module.exports = { renderUserSettings };
