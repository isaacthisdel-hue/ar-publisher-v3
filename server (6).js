const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const https = require("https");
const archiver = require("archiver");
const session = require("express-session");
const { v4: uuidv4 } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;

const GITHUB_CLIENT_ID     = process.env.GITHUB_CLIENT_ID;
const GITHUB_CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET;
const APP_URL              = (process.env.APP_URL || `http://localhost:${PORT}`).replace(/\/$/, "");

const UPLOADS_DIR = path.join("/tmp", "ar_uploads");
const OUTPUTS_DIR = path.join("/tmp", "ar_outputs");
[UPLOADS_DIR, OUTPUTS_DIR].forEach(d => fs.mkdirSync(d, { recursive: true }));

app.use(express.json());
app.use(session({
  secret: process.env.SESSION_SECRET || "ar-secret-" + uuidv4(),
  resave: false,
  saveUninitialized: false,
  cookie: { secure: false, maxAge: 24 * 60 * 60 * 1000 }
}));

// Serve static files from /app/public (not /tmp/public)
app.use(express.static(path.join(__dirname, "public")));
app.use("/outputs", express.static(OUTPUTS_DIR));

// ── Multer ────────────────────────────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => cb(null, uuidv4() + path.extname(file.originalname).toLowerCase()),
});
const upload = multer({
  storage,
  limits: { fileSize: 500 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    /\.(glb|usdz)$/i.test(file.originalname) ? cb(null, true) : cb(new Error("Only .glb and .usdz files allowed"));
  },
});

// ── HTTPS helper ──────────────────────────────────────────────────────────────
function httpsPost(hostname, path, headers, body) {
  return new Promise((resolve, reject) => {
    const bodyStr = typeof body === "string" ? body : JSON.stringify(body);
    const req = https.request({ hostname, path, method: "POST", headers: { ...headers, "Content-Length": Buffer.byteLength(bodyStr) } }, res => {
      let data = "";
      res.on("data", c => data += c);
      res.on("end", () => { try { resolve({ status: res.statusCode, body: JSON.parse(data) }); } catch (_) { resolve({ status: res.statusCode, body: data }); } });
    });
    req.on("error", reject);
    req.write(bodyStr);
    req.end();
  });
}

function httpsReq(method, hostname, urlPath, headers, body) {
  return new Promise((resolve, reject) => {
    const bodyStr = body ? (typeof body === "string" ? body : JSON.stringify(body)) : null;
    const req = https.request({
      hostname, path: urlPath, method,
      headers: { ...headers, ...(bodyStr ? { "Content-Length": Buffer.byteLength(bodyStr) } : {}) }
    }, res => {
      let data = "";
      res.on("data", c => data += c);
      res.on("end", () => { try { resolve({ status: res.statusCode, body: JSON.parse(data) }); } catch (_) { resolve({ status: res.statusCode, body: data }); } });
    });
    req.on("error", reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

function ghAPI(method, endpoint, token, body) {
  return httpsReq(method, "api.github.com", endpoint, {
    "Authorization": `token ${token}`,
    "Accept": "application/vnd.github+json",
    "User-Agent": "ar-publisher-v3",
    "Content-Type": "application/json",
  }, body).then(res => {
    if (res.status >= 400) throw new Error(res.body?.message || `GitHub error ${res.status}`);
    return res.body;
  });
}

// ── AR page builder ───────────────────────────────────────────────────────────
function buildARPage(slug, brand, label) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0,viewport-fit=cover">
  <title>${brand}</title>
  <script type="module" src="https://unpkg.com/@google/model-viewer/dist/model-viewer.min.js"></script>
  <link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@400;600&family=DM+Sans:wght@400;500;600&display=swap" rel="stylesheet">
  <style>
    *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
    :root{--amber:#C8873A;--bg:#111009;--surface:#1A1812;--border:rgba(200,135,58,0.15);--border-dim:rgba(255,255,255,0.06);--cream:#F2EDE4;--muted:rgba(242,237,228,0.45)}
    html,body{height:100%;width:100%;overflow:hidden;background:var(--bg);color:var(--cream);font-family:'DM Sans',sans-serif;-webkit-font-smoothing:antialiased}
    model-viewer{position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;top:0;left:0}
    .page{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;padding:max(env(safe-area-inset-top),22px) 28px max(env(safe-area-inset-bottom),30px)}
    .top-label{display:flex;align-items:center;gap:10px;animation:fadeDown .6s ease both}
    .top-line{flex:1;height:1px;max-width:40px;background:var(--border)}
    .top-text{font-size:10px;font-weight:600;letter-spacing:.22em;text-transform:uppercase;color:var(--amber);opacity:.85}
    .title-block{text-align:center;margin-top:16px;animation:fadeDown .6s .1s ease both}
    .dish-name{font-family:'Cormorant Garamond',serif;font-size:clamp(44px,13vw,62px);font-weight:600;line-height:1;color:var(--cream)}
    .dish-sub{font-size:12.5px;color:var(--muted);margin-top:8px;letter-spacing:.04em}
    .center-wrap{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;width:100%}
    .tap-hint{font-size:11px;font-weight:500;letter-spacing:.18em;text-transform:uppercase;color:var(--muted);margin-bottom:24px;animation:fadeIn .8s .5s ease both}
    .ar-btn{position:relative;width:min(66vw,270px);height:min(66vw,270px);border-radius:50%;background:none;border:none;cursor:pointer;-webkit-tap-highlight-color:transparent;display:flex;align-items:center;justify-content:center;animation:fadeIn .7s .2s ease both}
    .ring1{position:absolute;inset:-18px;border-radius:50%;border:1px solid rgba(200,135,58,.12);animation:breathe 4s ease-in-out infinite}
    .ring2{position:absolute;inset:-36px;border-radius:50%;border:1px solid rgba(200,135,58,.06);animation:breathe 4s .8s ease-in-out infinite}
    .face{position:relative;width:100%;height:100%;border-radius:50%;border:1px solid var(--border);background:radial-gradient(circle at 38% 32%,rgba(200,135,58,.1) 0%,transparent 55%),radial-gradient(circle at 65% 72%,rgba(200,135,58,.05) 0%,transparent 45%),var(--surface);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;overflow:hidden;transition:transform .18s ease,border-color .18s ease;animation:glow 4s ease-in-out infinite}
    .ar-btn:active .face{transform:scale(.96);border-color:rgba(200,135,58,.5)}
    .face::after{content:'';position:absolute;top:-40%;left:-50%;width:35%;height:180%;background:linear-gradient(90deg,transparent,rgba(255,255,255,.04),transparent);transform:skewX(-15deg);animation:sweep 5s ease-in-out infinite}
    .rim{position:absolute;inset:14px;border-radius:50%;border:1px solid rgba(200,135,58,.12);pointer-events:none}
    .brand-area{display:flex;flex-direction:column;align-items:center;gap:6px;z-index:1}
    .brand-name{font-family:'Cormorant Garamond',serif;font-size:32px;font-weight:600;letter-spacing:.18em;color:var(--cream);line-height:1;opacity:.92}
    .brand-div{width:32px;height:1px;background:var(--border)}
    .brand-sub{font-size:9.5px;font-weight:600;letter-spacing:.25em;text-transform:uppercase;color:var(--amber);opacity:.8}
    .steps{display:flex;align-items:flex-start;gap:8px;margin-top:32px;animation:fadeUp .6s .45s ease both}
    .step{display:flex;flex-direction:column;align-items:center;gap:6px;width:72px}
    .step-num{width:24px;height:24px;border-radius:50%;border:1px solid var(--border);display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;color:var(--amber)}
    .step-lbl{font-size:10.5px;color:var(--muted);text-align:center;line-height:1.4}
    .step-line{width:16px;height:1px;background:var(--border-dim);margin-top:12px;flex-shrink:0}
    .compat{margin-top:20px;display:flex;align-items:center;gap:12px;font-size:10.5px;color:var(--muted);animation:fadeUp .6s .55s ease both}
    .compat-sep{width:2px;height:2px;border-radius:50%;background:var(--border)}
    @keyframes fadeDown{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:translateY(0)}}
    @keyframes fadeUp{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}
    @keyframes fadeIn{from{opacity:0}to{opacity:1}}
    @keyframes breathe{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.4;transform:scale(1.03)}}
    @keyframes glow{0%,100%{box-shadow:0 4px 40px rgba(200,135,58,.08)}50%{box-shadow:0 4px 70px rgba(200,135,58,.18)}}
    @keyframes sweep{0%{left:-50%;opacity:0}20%{opacity:1}60%{left:130%;opacity:0}100%{left:130%;opacity:0}}
  </style>
</head>
<body>
  <model-viewer src="${slug}.glb" ios-src="${slug}.usdz" ar ar-modes="webxr scene-viewer quick-look">
    <button slot="ar-button" id="ar-btn" style="position:absolute;opacity:0;pointer-events:none;width:1px;height:1px;"></button>
  </model-viewer>
  <div class="page">
    <div class="top-label"><div class="top-line"></div><span class="top-text">${label}</span><div class="top-line"></div></div>
    <div class="title-block">
      <div class="dish-name">See it<br>on your table</div>
      <div class="dish-sub">Tap to bring this to life in your space</div>
    </div>
    <div class="center-wrap">
      <div class="tap-hint">Tap to preview</div>
      <button class="ar-btn" onclick="launchAR()">
        <div class="ring1"></div><div class="ring2"></div>
        <div class="face">
          <div class="rim"></div>
          <div class="brand-area">
            <div class="brand-name">${brand}</div>
            <div class="brand-div"></div>
            <div class="brand-sub">View in AR</div>
          </div>
        </div>
      </button>
      <div class="steps">
        <div class="step"><div class="step-num">1</div><div class="step-lbl">Tap the circle</div></div>
        <div class="step-line"></div>
        <div class="step"><div class="step-num">2</div><div class="step-lbl">Point at surface</div></div>
        <div class="step-line"></div>
        <div class="step"><div class="step-num">3</div><div class="step-lbl">See it appear</div></div>
      </div>
    </div>
    <div class="compat"><span>Works on iPhone &amp; Android</span><span class="compat-sep"></span><span>No app needed</span></div>
  </div>
  <script>
    function launchAR(){const mv=document.querySelector('model-viewer');if(mv&&mv.canActivateAR)mv.activateAR();else document.getElementById('ar-btn').click();}
  </script>
</body>
</html>`;
}

// ── Zip helper ────────────────────────────────────────────────────────────────
function zipFolder(src, dest) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(dest);
    const arc = archiver("zip", { zlib: { level: 6 } });
    out.on("close", resolve);
    arc.on("error", reject);
    arc.pipe(out);
    arc.directory(src, false);
    arc.finalize();
  });
}

function cleanup(p) {
  try { if (!fs.existsSync(p)) return; fs.statSync(p).isDirectory() ? fs.rmSync(p, { recursive: true, force: true }) : fs.unlinkSync(p); } catch (_) {}
}

// ── OAuth routes ──────────────────────────────────────────────────────────────
app.get("/auth/login", (req, res) => {
  const state = uuidv4();
  req.session.oauthState = state;
  res.redirect(`https://github.com/login/oauth/authorize?client_id=${GITHUB_CLIENT_ID}&scope=repo&state=${state}`);
});

app.get("/auth/callback", async (req, res) => {
  const { code, state } = req.query;
  if (!code || state !== req.session.oauthState) return res.redirect("/?error=auth_failed");
  try {
    const r = await httpsPost("github.com", "/login/oauth/access_token", {
      "Content-Type": "application/json",
      "Accept": "application/json",
      "User-Agent": "ar-publisher-v3",
    }, { client_id: GITHUB_CLIENT_ID, client_secret: GITHUB_CLIENT_SECRET, code });
    const token = r.body?.access_token;
    if (!token) throw new Error("No token returned");
    const user = await ghAPI("GET", "/user", token);
    req.session.token = token;
    req.session.username = user.login;
    res.redirect("/");
  } catch (err) {
    res.redirect(`/?error=${encodeURIComponent(err.message)}`);
  }
});

app.get("/auth/logout", (req, res) => { req.session.destroy(); res.redirect("/"); });

app.get("/api/me", (req, res) => {
  res.json(req.session.token ? { loggedIn: true, username: req.session.username } : { loggedIn: false });
});

// ── Build route ───────────────────────────────────────────────────────────────
app.post("/api/build", upload.fields([{ name: "glb", maxCount: 1 }, { name: "usdz", maxCount: 1 }]), async (req, res) => {
  const glbFile  = req.files?.glb?.[0];
  const usdzFile = req.files?.usdz?.[0];
  const slug     = (req.body.slug || "model").replace(/[^a-zA-Z0-9\-]/g, "-").toLowerCase();
  const brand    = req.body.brand || "VIEW";
  const label    = req.body.label || "On the menu";
  const pushToGH = req.body.push === "true";
  const token    = req.session.token;

  if (!glbFile || !usdzFile) return res.status(400).json({ error: "Both .glb and .usdz required." });
  if (pushToGH && !token)    return res.status(401).json({ error: "Not logged in with GitHub." });

  const id      = uuidv4();
  const siteDir = path.join(OUTPUTS_DIR, `site_${id}`);
  fs.mkdirSync(siteDir, { recursive: true });

  try {
    const html = buildARPage(slug, brand, label);
    fs.copyFileSync(glbFile.path,  path.join(siteDir, `${slug}.glb`));
    fs.copyFileSync(usdzFile.path, path.join(siteDir, `${slug}.usdz`));
    fs.writeFileSync(path.join(siteDir, "index.html"), html, "utf8");

    const zipPath = path.join(OUTPUTS_DIR, `${slug}_${id}.zip`);
    await zipFolder(siteDir, zipPath);

    let github = null;
    if (pushToGH) {
      const owner    = req.session.username;
      const repoName = `ar-${slug}-${Date.now()}`;
      const glbBuf   = fs.readFileSync(path.join(siteDir, `${slug}.glb`));
      const usdzBuf  = fs.readFileSync(path.join(siteDir, `${slug}.usdz`));

      await ghAPI("POST", "/user/repos", token, { name: repoName, private: false, auto_init: false, description: "AR experience" });

      for (const [fp, content] of [["index.html", html], [`${slug}.glb`, glbBuf], [`${slug}.usdz`, usdzBuf]]) {
        await ghAPI("PUT", `/repos/${owner}/${repoName}/contents/${fp}`, token, {
          message: `Add ${fp}`, content: Buffer.from(content).toString("base64"),
        });
      }

      try { await ghAPI("POST", `/repos/${owner}/${repoName}/pages`, token, { source: { branch: "main", path: "/" } }); } catch (_) {}
      github = { owner, repoName, url: `https://${owner}.github.io/${repoName}/` };
    }

    cleanup(siteDir);
    cleanup(glbFile.path);
    cleanup(usdzFile.path);

    res.json({ zipPath: `/outputs/${slug}_${id}.zip`, zipName: `${slug}_ar.zip`, github });
  } catch (err) {
    cleanup(siteDir);
    res.status(500).json({ error: err.message });
  }
});

// Cleanup old files hourly
setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  try { [UPLOADS_DIR, OUTPUTS_DIR].forEach(dir => fs.readdirSync(dir).forEach(f => { const p = path.join(dir, f); if (fs.statSync(p).mtimeMs < cutoff) cleanup(p); })); } catch (_) {}
}, 15 * 60 * 1000);

app.listen(PORT, "0.0.0.0", () => console.log(`AR Publisher v3 running on port ${PORT}`));
