// helpers/initBrowser.js
const playwright = require("playwright");
// cloakbrowser = Chromium stealth (drop-in Playwright). Dipakai kalau terpasang,
// karena Chromium bawaan Playwright gampang dikenali di halaman OAuth Google.
let chromium = playwright.chromium;
let ENGINE = "playwright-chromium";
try {
  const cb = require("cloakbrowser");
  if (cb && cb.chromium) {
    chromium = cb.chromium;
    ENGINE = "cloakbrowser";
  }
} catch (_) {}
const { spawn, execFile } = require("child_process");
const clientLog = require("../utils/clientLog");
const path = require("path");
const fs = require("fs").promises;
const net = require("net");
require("dotenv").config();

const generateRandomPort = (min, max) =>
  Math.floor(Math.random() * (max - min + 1)) + min;
const TUNNEL_STARTUP_TIMEOUT_MS = parseInt(
  process.env.TUNNEL_STARTUP_TIMEOUT_MS || "12000",
  10
);
const TUNNEL_CHECK_INTERVAL_MS = parseInt(
  process.env.TUNNEL_CHECK_INTERVAL_MS || "400",
  10
);
const BROWSER_LAUNCH_TIMEOUT_MS = parseInt(
  process.env.BROWSER_LAUNCH_TIMEOUT_MS || "60000",
  10
);
const BROWSER_LAUNCH_RETRY_COUNT = parseInt(
  process.env.BROWSER_LAUNCH_RETRY_COUNT || "1",
  10
);
const BROWSER_LAUNCH_CONCURRENCY = Math.max(
  1,
  parseInt(process.env.BROWSER_LAUNCH_CONCURRENCY || "2", 10)
);
const BROWSER_LAUNCH_QUEUE_TIMEOUT_MS = parseInt(
  process.env.BROWSER_LAUNCH_QUEUE_TIMEOUT_MS || "180000",
  10
);
const BROWSER_CLOSE_TIMEOUT_MS = parseInt(
  process.env.BROWSER_CLOSE_TIMEOUT_MS || "3000",
  10
);
const TUNNEL_CLOSE_GRACE_MS = parseInt(
  process.env.TUNNEL_CLOSE_GRACE_MS || "500",
  10
);
const BROWSER_PRUNE_PROFILE_CACHE =
  process.env.BROWSER_PRUNE_PROFILE_CACHE !== "false";

let activeBrowserLaunches = 0;
const browserLaunchWaiters = [];

function releaseBrowserLaunchSlot() {
  activeBrowserLaunches = Math.max(0, activeBrowserLaunches - 1);
  if (
    browserLaunchWaiters.length > 0 &&
    activeBrowserLaunches < BROWSER_LAUNCH_CONCURRENCY
  ) {
    const next = browserLaunchWaiters.shift();
    activeBrowserLaunches += 1;
    next();
  }
}

async function acquireBrowserLaunchSlot(index) {
  if (activeBrowserLaunches < BROWSER_LAUNCH_CONCURRENCY) {
    activeBrowserLaunches += 1;
    return;
  }

  clientLog(
    `Launch queue full (${activeBrowserLaunches}/${BROWSER_LAUNCH_CONCURRENCY}). Waiting for slot...`,
    "warning",
    index
  );

  await new Promise((resolve, reject) => {
    let settled = false;
    const timeoutId = setTimeout(() => {
      if (settled) return;
      settled = true;
      const queueIndex = browserLaunchWaiters.indexOf(resolver);
      if (queueIndex >= 0) browserLaunchWaiters.splice(queueIndex, 1);
      reject(
        new Error(
          `Browser launch queue timeout - waited ${BROWSER_LAUNCH_QUEUE_TIMEOUT_MS}ms`
        )
      );
    }, BROWSER_LAUNCH_QUEUE_TIMEOUT_MS);

    const resolver = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      resolve();
    };

    browserLaunchWaiters.push(resolver);
  });
}

function killProcessTree(pid, index, label = "process") {
  return new Promise(resolve => {
    if (!pid || Number.isNaN(Number(pid))) {
      resolve(false);
      return;
    }

    if (process.platform === "win32") {
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], err => {
        if (err) {
          clientLog(
            `Failed to taskkill ${label} PID ${pid}: ${err.message}`,
            "warning",
            index
          );
          resolve(false);
          return;
        }
        clientLog(
          `Force-killed ${label} PID ${pid} with taskkill`,
          "info",
          index
        );
        resolve(true);
      });
      return;
    }

    try {
      process.kill(pid, "SIGKILL");
      resolve(true);
    } catch (err) {
      clientLog(
        `Failed to kill ${label} PID ${pid}: ${err.message}`,
        "warning",
        index
      );
      resolve(false);
    }
  });
}

// Test if SOCKS proxy is actually responding
const testSOCKSConnection = (port, index = 0) => {
  return new Promise(resolve => {
    const socket = new net.Socket();
    let connected = false;

    const cleanup = () => {
      if (!socket.destroyed) {
        socket.destroy();
      }
    };

    socket.setTimeout(3000);

    socket.on("connect", () => {
      connected = true;
      cleanup();
      resolve(true);
    });

    socket.on("timeout", () => {
      cleanup();
      resolve(false);
    });

    socket.on("error", () => {
      cleanup();
      resolve(false);
    });

    try {
      socket.connect(port, "127.0.0.1");
    } catch (err) {
      cleanup();
      resolve(false);
    }
  });
};

const startTunnel = (proxyHost, proxyPort, proxyUser, proxyPass, index = 0) => {
  const randomPort = generateRandomPort(50000, 55000);

  // Auto-detect: if port is 44444, use 44445 for SOCKS5
  // Some proxies have HTTP on 44444 and SOCKS5 on 44445
  let socksPort = proxyPort;
  if (proxyPort === "44444" || proxyPort === 44444) {
    socksPort = "44445";
    clientLog(
      `Proxy port 44444 detected, using 44445 for SOCKS5 connection`,
      "info",
      index
    );
  }

  // tunnel.exe dari folder project; kalau hilang (antivirus), pakai tunnel Node.
  const forward = `-F=socks5://${encodeURIComponent(
    proxyUser
  )}:${encodeURIComponent(proxyPass)}@${proxyHost}:${socksPort}`;
  const tunnelExe = path.join(process.cwd(), "tunnel.exe");
  const tunnelCommand = require("fs").existsSync(tunnelExe)
    ? [tunnelExe, `-L=:${randomPort}`, forward]
    : [
        process.execPath,
        path.join(__dirname, "socksTunnel.js"),
        `-L=:${randomPort}`,
        forward
      ];

  clientLog(
    `Starting tunnel on port ${randomPort} for ${proxyHost}:${socksPort} (SOCKS5)`,
    "info",
    index
  );
  const tunnelProcess = spawn(tunnelCommand[0], tunnelCommand.slice(1), {
    stdio: ["ignore", "pipe", "pipe"]
  });

  // Capture both stdout and stderr for debugging
  let errorOutput = "";
  let stdOutput = "";

  if (tunnelProcess.stderr) {
    tunnelProcess.stderr.on("data", data => {
      const msg = data.toString();
      errorOutput += msg;
      // Log critical errors immediately
      if (
        msg.toLowerCase().includes("error") ||
        msg.toLowerCase().includes("failed")
      ) {
        clientLog(`Tunnel stderr: ${msg.trim()}`, "warning", index);
      }
    });
  }

  if (tunnelProcess.stdout) {
    tunnelProcess.stdout.on("data", data => {
      stdOutput += data.toString();
    });
  }

  return new Promise((resolve, reject) => {
    let hasResolved = false;
    const startedAt = Date.now();
    let checking = false;
    let pollTimer = null;

    const cleanupPoll = () => {
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
    };

    const scheduleNextPoll = () => {
      if (hasResolved) return;
      pollTimer = setTimeout(checkReady, TUNNEL_CHECK_INTERVAL_MS);
    };

    const checkReady = async () => {
      if (hasResolved || checking) return;
      checking = true;
      try {
        if (tunnelProcess.exitCode !== null) {
          const errorMsg = errorOutput
            ? `: ${errorOutput.trim().slice(0, 200)}`
            : "";
          hasResolved = true;
          cleanupPoll();
          reject(
            new Error(
              `Tunnel already exited with code ${tunnelProcess.exitCode}${errorMsg}`
            )
          );
          return;
        }

        const isConnectable = await testSOCKSConnection(randomPort, index);
        if (isConnectable) {
          hasResolved = true;
          cleanupPoll();
          clientLog(
            `Tunnel started successfully on port ${randomPort}`,
            "success",
            index
          );
          if (stdOutput.trim()) {
            clientLog(
              `Tunnel output: ${stdOutput.trim().slice(0, 100)}`,
              "info",
              index
            );
          }
          resolve({ tunnelProcess, randomPort });
          return;
        }

        const elapsed = Date.now() - startedAt;
        if (elapsed >= TUNNEL_STARTUP_TIMEOUT_MS) {
          hasResolved = true;
          cleanupPoll();
          clientLog(
            `SOCKS port ${randomPort} not ready within ${TUNNEL_STARTUP_TIMEOUT_MS}ms`,
            "err",
            index
          );
          tunnelProcess.kill("SIGTERM");
          reject(new Error(`SOCKS proxy not responding on port ${randomPort}`));
          return;
        }
      } catch (err) {
        hasResolved = true;
        cleanupPoll();
        reject(err);
        return;
      } finally {
        checking = false;
      }

      scheduleNextPoll();
    };

    tunnelProcess.on("error", err => {
      if (!hasResolved) {
        cleanupPoll();
        clientLog(`Tunnel spawn error: ${err.message}`, "err", index);
        clientLog(
          `Make sure the proxy host, port and credentials are correct`,
          "warning",
          index
        );
        hasResolved = true;
        reject(err);
      }
    });

    tunnelProcess.on("exit", code => {
      if (code !== 0 && !hasResolved) {
        cleanupPoll();
        const errorMsg = errorOutput
          ? ` - ${errorOutput.trim().slice(0, 200)}`
          : "";
        clientLog(`Tunnel exited with code ${code}${errorMsg}`, "err", index);
        hasResolved = true;
        reject(new Error(`Tunnel process exited with code ${code}`));
      }
    });

    scheduleNextPoll();
  });
};

class BrowserInit {
  constructor(proxy, index, email, useProxy, headless) {
    this.index = index || 0;
    this.proxy = proxy;
    this.email = email;
    this.tunnel = null;
    this.browser = null;
    this.context = null;
    this.page = null;
    this.usingLocal = !useProxy;

    // Allow headless to be overridden by environment variable
    // FORCE_HEADLESS=true → always headless
    // FORCE_HEADLESS=false → always show windows
    if (process.env.FORCE_HEADLESS === "true") {
      this.headless = true;
    } else if (process.env.FORCE_HEADLESS === "false") {
      this.headless = false;
    } else {
      this.headless = headless;
    }

    this.profileDir = path.join(
      __dirname,
      "..",
      "profiles",
      email.replace(/[^a-z0-9]/gi, "_")
    );
    this.tunnelHealthy = true; // Track tunnel health
    this._closePromise = null;
    this._launchProfileDir = null;
  }

  // Check if tunnel is still alive
  isTunnelAlive() {
    if (!this.tunnel || !this.tunnel.tunnelProcess) return true; // No tunnel = local network
    return this.tunnel.tunnelProcess.exitCode === null;
  }

  // Monitor tunnel process for crashes
  monitorTunnel() {
    if (this.tunnel && this.tunnel.tunnelProcess) {
      this.tunnel.tunnelProcess.on("exit", code => {
        if (code !== 0) {
          clientLog(
            `⚠️  Tunnel crashed with exit code ${code}`,
            "err",
            this.index
          );
          this.tunnelHealthy = false;
        }
      });
    }
  }

  calculateWindowPosition() {
    // Chrome kecil & berjejer samping (permintaan Arkan). Bisa diatur lewat env.
    const windowWidth = parseInt(process.env.BROWSER_WINDOW_WIDTH || "320", 10);
    const windowHeight = parseInt(process.env.BROWSER_WINDOW_HEIGHT || "400", 10);
    const screenWidth = parseInt(process.env.BROWSER_SCREEN_WIDTH || "1920", 10);
    const screenHeight = parseInt(process.env.BROWSER_SCREEN_HEIGHT || "1080", 10);

    // Jumlah kolom = jumlah thread yang aktif (permintaan Arkan): baris berikutnya
    // mulai lagi dari kolom 0 setelah sejumlah thread terisi, bukan melebar ke ujung.
    const threads = Math.max(
      1,
      parseInt(
        process.env.BROWSER_GRID_COLUMNS ||
          process.env.MAX_ACTIVE_BROWSERS ||
          process.env.MAX_THREADS ||
          "3",
        10
      )
    );
    const maxColumns = Math.min(threads, Math.max(1, Math.floor(screenWidth / windowWidth)));
    const column = this.index % maxColumns;
    const row = Math.floor(this.index / maxColumns);

    let xPosition = column * windowWidth;
    let yPosition = row * windowHeight;

    if (yPosition + windowHeight > screenHeight) {
      yPosition = 0;
    }

    clientLog(
      `[Thread ${this
        .index}] Window positioned at (${xPosition}, ${yPosition}) - Grid: Col ${column}, Row ${row}`,
      "info",
      this.index
    );

    return { xPosition, yPosition, windowWidth, windowHeight };
  }

  async pruneProfileCache(profileDir = this.profileDir) {
    if (!BROWSER_PRUNE_PROFILE_CACHE) return;

    const cacheDirs = [
      path.join(profileDir, "Default", "Cache"),
      path.join(profileDir, "Default", "Code Cache"),
      path.join(profileDir, "Default", "GPUCache"),
      path.join(profileDir, "ShaderCache")
    ];

    for (const dir of cacheDirs) {
      try {
        await fs.rm(dir, { recursive: true, force: true });
      } catch (err) {
        clientLog(
          `Profile cache prune skipped: ${err.message}`,
          "warning",
          this.index
        );
      }
    }
  }

  async killBrowserProcessesForProfile(profileDir) {
    if (!profileDir || process.platform !== "win32") return;

    const safeProfileDir = String(profileDir).replace(/'/g, "''");
    const script = [
      `$profile = '${safeProfileDir}';`,
      '$processes = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine -like ("*" + $profile + "*") };',
      "foreach ($process in $processes) { try { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }"
    ].join(" ");

    await new Promise(resolve => {
      execFile(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
        () => resolve()
      );
    });
  }

  async launchPersistentWithTimeout(profileDir, browserOptions) {
    this._launchProfileDir = profileDir;
    let launchSlotAcquired = false;

    return new Promise((resolve, reject) => {
      let settled = false;

      let timeoutId = null;

      const finalize = cb => {
        if (settled) return;
        settled = true;
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
        if (launchSlotAcquired) {
          releaseBrowserLaunchSlot();
          launchSlotAcquired = false;
        }
        cb();
      };

      const startLaunch = async () => {
        try {
          await acquireBrowserLaunchSlot(this.index);
          if (settled) {
            releaseBrowserLaunchSlot();
            return;
          }
          launchSlotAcquired = true;
        } catch (queueErr) {
          finalize(() => reject(queueErr));
          return;
        }

        // Start launch timeout AFTER acquiring a launch slot so queue wait does not leak slots
        timeoutId = setTimeout(() => {
          finalize(() => {
            this.killBrowserProcessesForProfile(profileDir).catch(err => {
              clientLog(
                `Profile cleanup after launch timeout failed: ${err.message}`,
                "warning",
                this.index
              );
            });
            reject(
              new Error(
                `Browser launch timeout - exceeded ${BROWSER_LAUNCH_TIMEOUT_MS}ms`
              )
            );
          });
        }, BROWSER_LAUNCH_TIMEOUT_MS);

        clientLog(
          `Acquired browser launch slot (${activeBrowserLaunches}/${BROWSER_LAUNCH_CONCURRENCY})`,
          "info",
          this.index
        );

        chromium
          .launchPersistentContext(profileDir, browserOptions)
          .then(async browserContext => {
            if (settled) {
              try {
                await browserContext.close();
              } catch (_) {}
              return;
            }

            finalize(() => {
              browserContext.__profileDir = profileDir;
              resolve(browserContext);
            });
          })
          .catch(err => {
            finalize(() => {
              reject(err);
            });
          });
      };

      startLaunch();
    });
  }

  async launchBrowserWithRetry(browserOptions) {
    let lastError = null;
    let attempt = 0;
    const maxAttempts = Math.max(1, BROWSER_LAUNCH_RETRY_COUNT + 1);
    const launchVariants = [];

    if (
      process.platform === "win32" &&
      !this.headless &&
      process.env.PLAYWRIGHT_USE_SYSTEM_CHROME !== "false"
    ) {
      launchVariants.push({
        ...browserOptions,
        channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || "chrome"
      });
    }

    launchVariants.push(browserOptions);

    while (attempt < maxAttempts) {
      attempt += 1;
      const profileForAttempt =
        attempt === 1
          ? this.profileDir
          : `${this.profileDir}_retry_${Date.now()}`;

      if (attempt > 1) {
        clientLog(
          `Retrying browser launch (attempt ${attempt}/${maxAttempts}) with fresh profile`,
          "warning",
          this.index
        );
      }

      try {
        await fs.mkdir(profileForAttempt, { recursive: true });
        await this.pruneProfileCache(profileForAttempt);
        await this.killBrowserProcessesForProfile(profileForAttempt);

        for (const launchVariant of launchVariants) {
          try {
            return await this.launchPersistentWithTimeout(
              profileForAttempt,
              launchVariant
            );
          } catch (variantErr) {
            lastError = variantErr;
            if (launchVariant.channel) {
              clientLog(
                `Browser launch with channel ${launchVariant.channel} failed: ${variantErr.message}`,
                "warning",
                this.index
              );
            }
          }
        }
      } catch (err) {
        lastError = err;
        clientLog(
          `Browser launch attempt ${attempt} failed: ${err.message}`,
          "warning",
          this.index
        );
      }
    }

    throw lastError || new Error("Browser launch failed");
  }

  // ShardX = anti-detect browser (patchright + Chromium asli, patch level engine).
  // Profil disimpan per email supaya fingerprint & cookie-nya tetap sama antar run.
  async launchShardX() {
    const { ShardX } = await import("@proxyshard/shardx");
    const sdk = new ShardX();
    const storePath = path.join(process.cwd(), ".shardx-profiles.json");
    let store = {};
    try {
      store = JSON.parse(require("fs").readFileSync(storePath, "utf8"));
    } catch (_) {}
    const key = String(this.email || `thread_${this.index}`);

    let profile = null;
    if (store[key]) {
      try {
        const list = await sdk.listProfiles();
        profile = (list || []).find(p => (p.id || p.profileId) === store[key]) || null;
      } catch (_) {}
    }
    if (!profile) {
      profile = await sdk.createProfile(process.env.SHARDX_PROFILE_TEMPLATE || "win-rtx4060");
      store[key] = profile.id || profile.profileId;
      try {
        require("fs").writeFileSync(storePath, JSON.stringify(store, null, 2));
      } catch (_) {}
    }

    clientLog(
      `ShardX: profil ${store[key]} (${this.headless ? "headless" : "headful"})`,
      "info",
      this.index
    );
    const { browser, close } = await sdk.session(profile, {
      proxy: this._shardxProxyUrl,
      ...(this.headless ? { headless: true } : {})
    });
    this._shardxClose = close;
    clientLog("ShardX: browser siap", "success", this.index);
    return browser;
  }

  async initBrowser() {
    clientLog(`Initializing browser (engine: ${ENGINE})`, "info", this.index);
    clientLog(
      `Browser mode: headless=${this.headless}, platform=${process.platform}`,
      "info",
      this.index
    );

    // Session detection for RDP environments
    const sessionName = process.env.SESSIONNAME || "unknown";
    const isRDPSession =
      sessionName && !sessionName.toLowerCase().includes("console");
    clientLog(
      `Session: ${sessionName} ${isRDPSession
        ? "[RDP/Remote]"
        : "[Console/Local]"}`,
      "info",
      this.index
    );

    if (process.env.FORCE_HEADLESS) {
      clientLog(
        `!!! FORCE_HEADLESS=${process.env
          .FORCE_HEADLESS} - overriding headless to ${process.env
          .FORCE_HEADLESS === "true"}`,
        "warning",
        this.index
      );
    }

    const browserArgs = [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-blink-features=AutomationControlled",
      "--disable-dev-shm-usage",
      "--start-maximized",
      "--disable-infobars",
      "--lang=en-US,en",

      "--no-first-run",
      "--no-default-browser-check"
    ];

    // RDP environment detection and visibility flags
    const isRDPEnvironment =
      process.env.SESSIONNAME &&
      process.env.SESSIONNAME.toLowerCase().includes("rdp");
    if (isRDPEnvironment && !this.headless) {
      browserArgs.push("--new-window");
      browserArgs.push("--restore-last-session");
      clientLog(
        `[RDP Mode Detected] Adding visibility flags for interactive sessions`,
        "info",
        this.index
      );
    }

    const {
      xPosition,
      yPosition,
      windowWidth,
      windowHeight
    } = this.calculateWindowPosition();

    browserArgs.push(`--window-position=${xPosition},${yPosition}`);
    browserArgs.push(`--window-size=${windowWidth},${windowHeight}`);

    // Chrome asli kalau ada: Chromium bawaan Playwright gampang dikenali Google
    // (build berbeda + flag --enable-automation). Chrome asli menghilangkan
    // dua penanda itu sekaligus.
    const chromePaths = [
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe"
    ];
    const wantChrome =
      (process.env.BROWSER_CHANNEL || "chrome").toLowerCase() === "chrome" &&
      chromePaths.some(p => require("fs").existsSync(p));

    const browserOptions = {
      headless: this.headless,
      args: browserArgs,
      timeout: BROWSER_LAUNCH_TIMEOUT_MS,
      // Playwright menambahkan --enable-automation secara default.
      ignoreDefaultArgs: ["--enable-automation"],
      ...(wantChrome ? { channel: "chrome" } : {})
    };
    clientLog(
      `Browser engine: ${ENGINE}${wantChrome ? " + channel chrome" : " + bundled chromium"}`,
      "info",
      this.index
    );

    try {
      await fs.mkdir(this.profileDir, { recursive: true });
      await this.killBrowserProcessesForProfile(this.profileDir);

      // ShardX: browser anti-detect (patchright + Chromium asli). Dia menerima
      // proxy langsung, jadi tunnel lokal tidak diperlukan saat dipakai.
      const useShardX =
        // default MATI: ShardX tidak menyelesaikan gerbang consent Google dan launch-nya
        // ~8,8s vs ~1,1s. Nyalakan dengan SHARDX_ENGINE=true kalau memang perlu.
        (process.env.SHARDX_ENGINE || "false") === "true" &&
        Boolean(this.proxy) &&
        !this.usingLocal;

      if (useShardX) {
        const scheme = (process.env.BROWSER_PROXY_MODE || "socks5").toLowerCase() === "http" ? "http" : "socks5";
        const creds =
          this.proxy.username && this.proxy.password
            ? `${encodeURIComponent(this.proxy.username)}:${encodeURIComponent(this.proxy.password)}@`
            : "";
        this._shardxProxyUrl = `${scheme}://${creds}${this.proxy.ip}:${this.proxy.port}`;
        clientLog(`ShardX: proxy ${this.proxy.ip}:${this.proxy.port} (${scheme})`, "info", this.index);
      } else if (this.proxy && !this.usingLocal) {
        // Wrap tunnel startup with hard timeout (30 seconds - increased for slow proxies)
        let tunnelTimer = null;
        const tunnelTimeout = new Promise((_, reject) => {
          tunnelTimer = setTimeout(
            () =>
              reject(new Error("Tunnel startup timeout - exceeded 30 seconds")),
            30000
          );
        });

        clientLog("Starting proxy tunnel...", "info", this.index);
        try {
          this.tunnel = await Promise.race([
            startTunnel(
              this.proxy.ip,
              this.proxy.port,
              this.proxy.username,
              this.proxy.password,
              this.index
            ),
            tunnelTimeout
          ]);
          if (tunnelTimer) clearTimeout(tunnelTimer);

          this.monitorTunnel(); // Start monitoring tunnel health
          browserOptions.proxy = {
            server: `socks5://127.0.0.1:${this.tunnel.randomPort}`
          };
          clientLog("Using proxy via tunnel", "info", this.index);
          clientLog(
            `Proxy configuration: ${this.proxy.ip}:${this.proxy
              .port} -> localhost:${this.tunnel.randomPort}`,
            "info",
            this.index
          );
        } catch (tunnelErr) {
          if (tunnelTimer) clearTimeout(tunnelTimer);
          clientLog(
            `Failed to start tunnel: ${tunnelErr.message}`,
            "err",
            this.index
          );
          clientLog(
            `Proxy: ${this.proxy.ip}:${this.proxy
              .port} may be down or credentials invalid`,
            "warning",
            this.index
          );
          throw new Error(`Tunnel startup failed: ${tunnelErr.message}`);
        }
      } else {
        clientLog(
          "No proxy configured, using local internet",
          "info",
          this.index
        );
      }

      clientLog("Launching browser...", "info", this.index);
      const launchStart = Date.now();
      if (this._shardxProxyUrl) {
        this.browser = await this.launchShardX();
      } else {
        this.browser = await this.launchBrowserWithRetry(browserOptions);
      }
      const launchMs = Date.now() - launchStart;
      clientLog(
        `Browser launch completed in ${launchMs}ms`,
        "info",
        this.index
      );

      this.context =
        typeof this.browser.contexts === "function" ? this.browser.contexts()[0] : this.browser;
      const existingPages = this.context.pages();
      this.page =
        existingPages.length > 0
          ? existingPages[0]
          : await this.context.newPage();

      await this.page.context().addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", {
          get: () => false
        });

        const originalQuery = window.navigator.permissions.query;

        window.navigator.permissions.query = parameters =>
          parameters.name === "notifications"
            ? Promise.resolve({
                state: Notification.permission
              })
            : originalQuery(parameters);

        const getParameter = WebGLRenderingContext.prototype.getParameter;

        WebGLRenderingContext.prototype.getParameter = function(parameter) {
          if (parameter === 37445) {
            return "Intel Open Source Technology Center";
          }

          if (parameter === 37446) {
            return "Mesa DRI Intel(R) HD Graphics";
          }

          return getParameter.call(this, parameter);
        };

        HTMLCanvasElement.prototype.toDataURL = new Proxy(
          HTMLCanvasElement.prototype.toDataURL,
          {
            apply(target, thisArg, args) {
              return Reflect.apply(target, thisArg, args);
            }
          }
        );

        const originalAttachShadow = Element.prototype.attachShadow;

        Element.prototype.attachShadow = function attachShadow(options) {
          return originalAttachShadow.call(this, {
            ...options,
            mode: "open"
          });
        };
      });

      // Aggressive window visibility for RDP environments
      if (!this.headless) {
        try {
          await this.page.bringToFront();
          clientLog(`Page brought to front`, "info", this.index);
        } catch (err) {
          clientLog(
            `bringToFront failed: ${err.message}`,
            "warning",
            this.index
          );
        }

        // Additional attempts to make window visible in RDP
        try {
          await this.page.evaluate(() => window.focus());
          clientLog(`Window focus set via JavaScript`, "info", this.index);
        } catch (_) {}

        // Delay to allow window to render before continuing
        await new Promise(resolve => setTimeout(resolve, 1000));

        await this.page.setViewportSize({
          width: windowWidth,
          height: windowHeight
        });
      }

      clientLog("Browser initialized", "done", this.index);
      return true;
    } catch (err) {
      clientLog(
        `Browser initialization failed: ${err.message}`,
        "err",
        this.index
      );
      // Ensure cleanup on error
      await this.close();
      return false;
    }
  }

  async close() {
    if (this._shardxClose) {
      try {
        await this._shardxClose();
      } catch (_) {}
      this._shardxClose = null;
      this.browser = null;
      this.context = null;
      this.page = null;
      return;
    }

    if (this._closePromise) return this._closePromise;

    this._closePromise = (async () => {
      const browserContext = this.browser;
      const launchProfileDir = this._launchProfileDir;

      try {
        if (this.tunnel && this.tunnel.tunnelProcess) {
          const tunnelPid = this.tunnel.tunnelProcess.pid;
          this.tunnel.tunnelProcess.kill("SIGTERM");
          await new Promise(resolve =>
            setTimeout(resolve, TUNNEL_CLOSE_GRACE_MS)
          );
          if (this.tunnel.tunnelProcess.exitCode === null) {
            await killProcessTree(tunnelPid, this.index, "tunnel");
          }
          clientLog("Tunnel closed", "info", this.index);
        }
      } catch (tunnelError) {
        clientLog(
          `Error closing tunnel: ${tunnelError.message}`,
          "err",
          this.index
        );
      }

      try {
        if (browserContext) {
          await Promise.race([
            browserContext.close(),
            new Promise((_, reject) =>
              setTimeout(
                () => reject(new Error("Browser close timeout")),
                BROWSER_CLOSE_TIMEOUT_MS
              )
            )
          ]);
          clientLog("Browser closed", "info", this.index);
        } else if (launchProfileDir) {
          await this.killBrowserProcessesForProfile(launchProfileDir);
        }
      } catch (browserError) {
        clientLog(
          `Error closing browser: ${browserError.message}`,
          "err",
          this.index
        );
        try {
          const browserObj = browserContext && typeof browserContext.browser === 'function' ? browserContext.browser() : null;
          const browserProcess =
            (browserObj && typeof browserObj.process === 'function' ? browserObj.process() : null) ||
            (browserContext && typeof browserContext.process === 'function' ? browserContext.process() : null);
          const browserPid =
            browserProcess && browserProcess.pid ? browserProcess.pid : null;
          if (browserPid) {
            await killProcessTree(browserPid, this.index, "browser");
          } else if (launchProfileDir) {
            await this.killBrowserProcessesForProfile(launchProfileDir);
          }
        } catch (forceErr) {
          clientLog(
            `Error force-killing browser process: ${forceErr.message}`,
            "warning",
            this.index
          );
        }
      } finally {
        this.browser = null;
        this.context = null;
        this.page = null;
        this.tunnel = null;
        this._launchProfileDir = null;
        this._closePromise = null;
      }
    })();

    return this._closePromise;
  }
  static async preflightEngine() {
    try {
      const pw = require("playwright");
      if (!pw || !pw.chromium) {
        return { ok: false, message: "Playwright chromium not available" };
      }
      return { ok: true, message: `playwright ready (${process.env.BROWSER_ENGINE || "chromium"})` };
    } catch (err) {
      return { ok: false, message: `Browser engine check failed: ${err.message}` };
    }
  }
}

module.exports = BrowserInit;
