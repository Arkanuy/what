const { icons, getFontLinks, getBaseStyles, escapeHtml, safeJson } = require('../shared/theme');

/**
 * Halaman admin: cari token Growtopia per email (Single & Bulk / Upload File).
 */
const renderTokenLookup = (data = {}) => {
    const {
        mode = 'single',
        email = '',
        record = null,
        refresh = null,
        error = '',
        bulkInput = '',
        uploadedFileName = '',
        bulkRefresh = false,
        bulkResults = null,
        bulkSummary = null
    } = data;

    const isBulk = mode === 'bulk' || Boolean(bulkResults);

    const dev = (record && record.device_information) || {};
    const rid = record ? record.rid || dev.rid || '' : '';
    const mac = record ? record.mac || dev.mac || '' : '';
    const wk = record ? record.wk || dev.wk || '' : '';
    const token = record ? String(record.token || '') : '';
    const recEmail = record ? String(record.email || email) : email;
    const bundle = record && token ? `${recEmail}|${mac}:${rid}:${wk}:${token}` : '';

    const badge = refresh
        ? refresh.ok
            ? `<span class="badge badge-success">${icons.checkCircle}<span>Token hidup, sudah diperbarui</span></span>`
            : refresh.dead
            ? `<span class="badge badge-danger">${icons.alertTriangle}<span>Token mati: ${escapeHtml(refresh.message)}</span></span>`
            : `<span class="badge badge-warning">${icons.info}<span>Gagal sementara: ${escapeHtml(refresh.message)}</span></span>`
        : '';

    const validBundles = (bulkResults || []).filter(r => r.hasToken && r.bundle).map(r => r.bundle);
    const validRawPayloads = (bulkResults || []).filter(r => r.hasToken && r.rawPayload).map(r => r.rawPayload);
    const notFoundEmails = (bulkResults || []).filter(r => !r.found).map(r => r.email);

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Token Lookup — Admin Console</title>
    ${getFontLinks()}
    <style>
        ${getBaseStyles()}

        .lookup-form {
            display: flex;
            gap: 10px;
            flex-wrap: wrap;
        }

        .lookup-form .form-input {
            flex: 1 1 320px;
        }

        .kv {
            display: grid;
            grid-template-columns: 140px 1fr;
            gap: 10px 16px;
            font-size: 13.5px;
        }

        .kv .k {
            color: var(--text-muted);
            font-weight: 500;
        }

        .mono-break {
            font-family: var(--font-mono);
            word-break: break-all;
            font-size: 12.5px;
            color: var(--text-primary);
        }

        .code-textarea {
            width: 100%;
            padding: 13px 14px;
            border-radius: var(--radius-md);
            border: 1px solid var(--border-default);
            background: var(--bg-input);
            color: var(--text-primary);
            font-family: var(--font-mono);
            font-size: 12.5px;
            line-height: 1.55;
            resize: vertical;
        }

        .code-textarea:focus {
            outline: none;
            border-color: var(--accent);
            box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.16);
        }

        .dropzone {
            position: relative;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            text-align: center;
            gap: 8px;
            padding: 24px 18px;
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
            width: 38px;
            height: 38px;
            border-radius: 10px;
            background: var(--accent-soft);
            border: 1px solid var(--accent-border);
            color: var(--accent);
            display: inline-flex;
            align-items: center;
            justify-content: center;
        }

        .file-pill {
            display: none;
            align-items: center;
            gap: 6px;
            padding: 6px 11px;
            border-radius: var(--radius-sm);
            background: var(--success-soft);
            border: 1px solid var(--success-border);
            color: var(--success);
            font-family: var(--font-mono);
            font-size: 12px;
            max-width: 100%;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .file-pill.show {
            display: inline-flex;
        }

        .checkbox-row {
            display: inline-flex;
            align-items: center;
            gap: 9px;
            font-size: 13px;
            color: var(--text-secondary);
            cursor: pointer;
            user-select: none;
        }

        .checkbox-row input[type="checkbox"] {
            width: 16px;
            height: 16px;
            accent-color: var(--accent);
            cursor: pointer;
        }

        .toolbar {
            display: flex;
            gap: 8px;
            flex-wrap: wrap;
            margin-bottom: 16px;
        }

        .section-gap {
            margin-bottom: 20px;
        }

        .token-cell {
            max-width: 340px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            font-family: var(--font-mono);
            font-size: 12px;
            color: var(--text-primary);
        }
    </style>
</head>
<body>
    <nav class="nav">
        <div class="nav-content">
            <div class="nav-left">
                <div class="brand-mark">${icons.key}</div>
                <div class="nav-title-group">
                    <div class="nav-title">Token Lookup</div>
                    <div class="nav-subtitle">Cari token Growtopia per email atau bulk file</div>
                </div>
                <div class="nav-links" style="margin-left: 8px;">
                    <a href="/admin" class="nav-link">${icons.layoutDashboard}<span>Dashboard</span></a>
                    <a href="/admin/success-stats" class="nav-link">${icons.barChart}<span>Success Stats</span></a>
                    <a href="/admin/token-lookup" class="nav-link active">${icons.key}<span>Token Lookup</span></a>
                    <a href="/admin/screening" class="nav-link">${icons.monitor}<span>Live Screening</span></a>
                </div>
            </div>
            <div class="nav-right">
                <a href="/admin" class="btn btn-sm">${icons.arrowLeft}<span>Back to Dashboard</span></a>
            </div>
        </div>
    </nav>

    <div class="container">
        <header class="page-header">
            <div>
                <h1 class="page-title">Token Lookup</h1>
                <p class="page-desc">Ambil token satu per satu atau bulk sekaligus lewat paste daftar email / upload file (.txt, .csv, .xlsx).</p>
            </div>
        </header>

        <!-- Mode Tabs -->
        <div class="tabs" role="tablist">
            <button type="button" class="tab-btn ${!isBulk ? 'active' : ''}" onclick="switchLookupTab(event, 'singleTab')">
                ${icons.key}<span>Single Lookup</span>
            </button>
            <button type="button" class="tab-btn ${isBulk ? 'active' : ''}" onclick="switchLookupTab(event, 'bulkTab')">
                ${icons.upload}<span>Bulk &amp; Upload File</span>
            </button>
        </div>

        ${error ? `
        <div class="alert alert-danger" role="alert">
            ${icons.alertTriangle}
            <div>${escapeHtml(error)}</div>
        </div>
        ` : ''}

        <!-- SINGLE LOOKUP TAB -->
        <div id="singleTab" class="tab-content ${!isBulk ? 'active' : ''}">
            <div class="card section-gap">
                <div class="card-header">
                    <div class="card-title">${icons.mail}<span>Cari Berdasarkan Email</span></div>
                </div>
                <form class="lookup-form" method="GET" action="/admin/token-lookup">
                    <input type="email" name="email" class="form-input" value="${escapeHtml(email)}" placeholder="email@gmail.com" required>
                    <button class="btn btn-primary" type="submit">${icons.key}<span>Cari</span></button>
                    <button class="btn" type="submit" name="refresh" value="1">${icons.refresh}<span>Cari + Refresh</span></button>
                </form>
            </div>

            ${!email && !error ? `
            <div class="card">
                <div class="empty-state">
                    ${icons.inbox}
                    <p>Masukkan email di atas untuk melihat token, atau pindah ke tab <strong>Bulk &amp; Upload File</strong> untuk cari banyak email sekaligus.</p>
                </div>
            </div>
            ` : ''}

            ${record ? `
            <div class="card">
                <div class="card-header">
                    <div class="card-title">${icons.mail}<span>${escapeHtml(record.email || email)}</span></div>
                    ${badge}
                </div>
                <div class="kv">
                    <div class="k">Token</div><div class="mono-break">${escapeHtml(token || '-')}</div>
                    <div class="k">Panjang token</div><div class="tabular">${token.length}</div>
                    <div class="k">RID</div><div class="mono-break">${escapeHtml(rid || '-')}</div>
                    <div class="k">MAC</div><div class="mono-break">${escapeHtml(mac || '-')}</div>
                    <div class="k">WK</div><div class="mono-break">${escapeHtml(wk || '-')}</div>
                </div>
                <div style="margin-top: 18px;">
                    <div style="color: var(--text-muted); font-size: 12.5px; margin-bottom: 6px;">Format output (email|mac:rid:wk:token)</div>
                    <textarea id="singleBundleBox" class="code-textarea" readonly rows="3">${escapeHtml(bundle)}</textarea>
                </div>
                <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px;">
                    <button type="button" class="btn btn-primary btn-sm" onclick="copyText(document.getElementById('singleBundleBox').value, this)">
                        ${icons.copy}<span>Copy Bundel</span>
                    </button>
                    <a class="btn btn-sm" href="/admin/token-lookup?email=${encodeURIComponent(email)}&refresh=1">
                        ${icons.refresh}<span>Refresh token ini</span>
                    </a>
                </div>
            </div>
            ` : ''}
        </div>

        <!-- BULK & FILE UPLOAD TAB -->
        <div id="bulkTab" class="tab-content ${isBulk ? 'active' : ''}">
            <div class="card section-gap">
                <div class="card-header">
                    <div>
                        <div class="card-title">${icons.upload}<span>Bulk Token Lookup</span></div>
                        <div class="card-subtitle">Paste daftar email (1 per baris, format <code>email</code> atau <code>email|password</code> otomatis terdeteksi) dan/atau upload file</div>
                    </div>
                </div>

                <form method="POST" action="/admin/token-lookup" enctype="multipart/form-data">
                    <div class="grid-2" style="margin-bottom: 16px;">
                        <div class="form-group" style="margin-bottom: 0;">
                            <label class="form-label" for="bulkEmailsInput">Paste Daftar Email</label>
                            <textarea
                                id="bulkEmailsInput"
                                name="emails"
                                rows="7"
                                class="code-textarea"
                                placeholder="akun1@gmail.com&#10;akun2@gmail.com&#10;akun3@gmail.com|Password123"
                            >${escapeHtml(bulkInput)}</textarea>
                        </div>

                        <div class="form-group" style="margin-bottom: 0;">
                            <label class="form-label">Atau Upload File Daftar Email (.txt, .csv, .xlsx)</label>
                            <label class="dropzone" id="bulkDropzone" style="flex: 1;">
                                <input type="file" name="file" id="bulkFileInput" accept=".txt,.csv,.xlsx,.xls">
                                <div class="dropzone-icon">${icons.upload}</div>
                                <div style="font-size: 13.5px; font-weight: 600; color: var(--text-primary);">Klik untuk pilih file atau drag &amp; drop</div>
                                <div style="font-size: 12px; color: var(--text-muted);">Mendukung .txt, .csv, .xlsx (maks 10MB)</div>
                                <div class="file-pill ${uploadedFileName ? 'show' : ''}" id="bulkFilePill">${escapeHtml(uploadedFileName)}</div>
                            </label>
                        </div>
                    </div>

                    <div style="display: flex; justify-content: space-between; align-items: center; gap: 14px; flex-wrap: wrap;">
                        <label class="checkbox-row">
                            <input type="checkbox" name="refresh" value="1" ${bulkRefresh ? 'checked' : ''}>
                            <span>Sekalian refresh token yang ditemukan (cek hidup/mati ke server Growtopia)</span>
                        </label>
                        <button type="submit" class="btn btn-primary">
                            ${icons.key}<span>Ambil Bulk Token</span>
                        </button>
                    </div>
                </form>
            </div>

            ${bulkResults ? `
            <!-- Summary Stats -->
            <div class="grid-4">
                <div class="stat-card">
                    <div class="stat-label"><span>Total Email Unik</span>${icons.list}</div>
                    <div class="stat-value">${bulkSummary.total}</div>
                </div>
                <div class="stat-card">
                    <div class="stat-label"><span>Token Ditemukan</span>${icons.checkCircle}</div>
                    <div class="stat-value success">${bulkSummary.foundWithToken}</div>
                </div>
                <div class="stat-card">
                    <div class="stat-label"><span>Ada di DB (Tanpa Token)</span>${icons.info}</div>
                    <div class="stat-value warning">${bulkSummary.foundNoToken}</div>
                </div>
                <div class="stat-card">
                    <div class="stat-label"><span>Tidak Ditemukan</span>${icons.alertTriangle}</div>
                    <div class="stat-value danger">${bulkSummary.notFound}</div>
                </div>
            </div>

            <!-- Export & Copy Card -->
            <div class="card section-gap">
                <div class="card-header">
                    <div>
                        <div class="card-title">${icons.download}<span>Hasil Bulk Output</span></div>
                        <div class="card-subtitle">${validBundles.length} akun siap copy / download</div>
                    </div>
                </div>

                <div class="toolbar">
                    <button type="button" class="btn btn-primary btn-sm" onclick="copyBulk('bundle', this)" ${validBundles.length === 0 ? 'disabled' : ''}>
                        ${icons.copy}<span>Copy email|mac:rid:wk:token (${validBundles.length})</span>
                    </button>
                    <button type="button" class="btn btn-sm" onclick="copyBulk('rawPayload', this)" ${validRawPayloads.length === 0 ? 'disabled' : ''}>
                        ${icons.copy}<span>Copy mac:rid:wk:token</span>
                    </button>
                    <button type="button" class="btn btn-success-soft btn-sm" onclick="downloadBulk('bundle', 'tokens_email_bundle.txt')" ${validBundles.length === 0 ? 'disabled' : ''}>
                        ${icons.download}<span>Download .txt (email|mac:rid:wk:token)</span>
                    </button>
                    <button type="button" class="btn btn-sm" onclick="downloadBulk('rawPayload', 'tokens_only.txt')" ${validRawPayloads.length === 0 ? 'disabled' : ''}>
                        ${icons.download}<span>Download .txt (mac:rid:wk:token)</span>
                    </button>
                    ${notFoundEmails.length > 0 ? `
                    <button type="button" class="btn btn-warning btn-sm" onclick="downloadBulk('notFound', 'not_found_emails.txt')">
                        ${icons.download}<span>Download Not Found (${notFoundEmails.length})</span>
                    </button>
                    ` : ''}
                </div>

                <textarea class="code-textarea" readonly rows="6" placeholder="Tidak ada token ditemukan...">${escapeHtml(validBundles.join('\n'))}</textarea>
            </div>

            <!-- Detailed Table -->
            <div class="card">
                <div class="card-header">
                    <div class="card-title">${icons.fileText}<span>Detail Per Email</span></div>
                    <span class="badge badge-neutral tabular">${bulkResults.length} baris</span>
                </div>
                <div class="table-wrapper">
                    <table>
                        <thead>
                            <tr>
                                <th>#</th>
                                <th>Email</th>
                                <th>Status</th>
                                <th>Token / Bundel</th>
                                <th style="text-align: right;">Aksi</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${bulkResults.map((row, i) => {
                                let statusBadge = '<span class="badge badge-danger"><span class="badge-dot"></span>Not Found</span>';
                                if (row.found && row.hasToken) {
                                    if (row.refresh) {
                                        statusBadge = row.refresh.ok
                                            ? '<span class="badge badge-success"><span class="badge-dot"></span>Live &amp; Refreshed</span>'
                                            : row.refresh.dead
                                            ? '<span class="badge badge-danger"><span class="badge-dot"></span>Token Dead</span>'
                                            : '<span class="badge badge-warning"><span class="badge-dot"></span>Refresh Err</span>';
                                    } else {
                                        statusBadge = '<span class="badge badge-success"><span class="badge-dot"></span>Found</span>';
                                    }
                                } else if (row.found) {
                                    statusBadge = '<span class="badge badge-warning"><span class="badge-dot"></span>No Token</span>';
                                }
                                return `
                                <tr>
                                    <td class="mono" style="color: var(--text-muted);">${i + 1}</td>
                                    <td style="color: var(--text-primary); font-weight: 500;">${escapeHtml(row.email)}</td>
                                    <td>${statusBadge}</td>
                                    <td><div class="token-cell" title="${escapeHtml(row.bundle || '-')}">${escapeHtml(row.bundle || '-')}</div></td>
                                    <td style="text-align: right;">
                                        ${row.bundle ? `
                                        <button type="button" class="btn btn-sm" data-val="${escapeHtml(row.bundle)}" onclick="copyText(this.dataset.val, this)">
                                            ${icons.copy}<span>Copy</span>
                                        </button>
                                        ` : `<span style="color: var(--text-muted); font-size: 12px;">-</span>`}
                                    </td>
                                </tr>`;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
            </div>
            ` : ''}
        </div>
    </div>

    <script>
        const BULK_DATA = {
            bundle: ${safeJson(validBundles.join('\n'))},
            rawPayload: ${safeJson(validRawPayloads.join('\n'))},
            notFound: ${safeJson(notFoundEmails.join('\n'))}
        };

        function switchLookupTab(event, tabId) {
            event.preventDefault();
            document.querySelectorAll('.tab-content').forEach(el => el.classList.remove('active'));
            document.querySelectorAll('.tab-btn').forEach(el => el.classList.remove('active'));
            document.getElementById(tabId).classList.add('active');
            event.currentTarget.classList.add('active');
        }

        function copyText(text, btn) {
            if (!text) return;
            navigator.clipboard.writeText(text).then(() => {
                if (!btn) return;
                const span = btn.querySelector('span');
                if (span) {
                    const orig = span.textContent;
                    span.textContent = 'Copied!';
                    setTimeout(() => { span.textContent = orig; }, 1600);
                }
            }).catch(() => alert('Gagal menyalin ke clipboard'));
        }

        function copyBulk(key, btn) {
            copyText(BULK_DATA[key] || '', btn);
        }

        function downloadBulk(key, filename) {
            const content = BULK_DATA[key] || '';
            if (!content) return;
            const blob = new Blob([content + '\\n'], { type: 'text/plain;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        }

        const fileInput = document.getElementById('bulkFileInput');
        const filePill = document.getElementById('bulkFilePill');
        const dropzone = document.getElementById('bulkDropzone');
        if (fileInput) {
            fileInput.addEventListener('change', (e) => {
                const f = e.target.files[0];
                if (!f) { filePill.classList.remove('show'); return; }
                filePill.textContent = f.name + ' (' + Math.max(1, Math.round(f.size / 1024)) + ' KB)';
                filePill.classList.add('show');
            });
            ['dragenter', 'dragover'].forEach(ev => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add('dragover'); }));
            ['dragleave', 'drop'].forEach(ev => dropzone.addEventListener(ev, () => dropzone.classList.remove('dragover')));
        }
    </script>
</body>
</html>`;
};

module.exports = { renderTokenLookup };
