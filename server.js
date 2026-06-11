const express    = require('express');
const multer     = require('multer');
const cors       = require('cors');
const path       = require('path');
const fs         = require('fs');
const { v4: uuidv4 } = require('uuid');

const app  = express();
const PORT = process.env.PORT || 3001;

// ── CORS: allow any origin (Netlify + local dev) ──
app.use(cors());
app.use(express.json());

// ── UPLOADS FOLDER ──
const UPLOAD_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR);

// ── IN-MEMORY STORE ──
// transfers[code] = { files: [{id, originalName, size, mimetype, storedName}], expires: timestamp }
const transfers = {};
const EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_TOTAL_BYTES = 100 * 1024 * 1024; // 100 MB

// Code charset — no O, 0, I, 1, L
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function generateCode() {
  let code = '';
  for (let i = 0; i < 5; i++) {
    code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return code;
}
function uniqueCode() {
  let code;
  do { code = generateCode(); } while (transfers[code]);
  return code;
}

// ── MULTER: store with unique filename ──
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename:    (req, file, cb) => cb(null, uuidv4() + path.extname(file.originalname))
});
const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 } // per-file max 100MB
});

// ── PURGE EXPIRED (runs every 10 minutes) ──
setInterval(() => {
  const now = Date.now();
  for (const code in transfers) {
    if (transfers[code].expires < now) {
      // Delete stored files
      transfers[code].files.forEach(f => {
        const fp = path.join(UPLOAD_DIR, f.storedName);
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      });
      delete transfers[code];
      console.log(`Purged expired transfer: ${code}`);
    }
  }
}, 10 * 60 * 1000);

// ═══════════════════════════════════
//  ROUTES
// ═══════════════════════════════════

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', transfers: Object.keys(transfers).length });
});

// ── UPLOAD ──
app.post('/api/upload', upload.array('files', 20), (req, res) => {
  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ error: 'No files uploaded.' });
  }

  // Total size check
  const totalSize = req.files.reduce((s, f) => s + f.size, 0);
  if (totalSize > MAX_TOTAL_BYTES) {
    // Clean up
    req.files.forEach(f => fs.existsSync(f.path) && fs.unlinkSync(f.path));
    return res.status(413).json({ error: 'Total size exceeds 100 MB limit.' });
  }

  const code = uniqueCode();
  transfers[code] = {
    files: req.files.map(f => ({
      id:           uuidv4(),
      originalName: f.originalname,
      size:         f.size,
      mimetype:     f.mimetype,
      storedName:   f.filename
    })),
    created: Date.now(),
    expires: Date.now() + EXPIRY_MS
  };

  console.log(`New transfer ${code} — ${req.files.length} file(s), ${(totalSize/1024/1024).toFixed(2)} MB`);

  res.json({
    code,
    files: transfers[code].files.map(({ id, originalName, size, mimetype }) => ({
      id, originalName, size, mimetype
    })),
    expires: transfers[code].expires
  });
});

// ── LOOKUP ──
app.get('/api/transfer/:code', (req, res) => {
  const code = req.params.code.toUpperCase().trim();
  const t = transfers[code];

  if (!t) return res.status(404).json({ error: 'Code not found or expired.' });
  if (t.expires < Date.now()) {
    t.files.forEach(f => {
      const fp = path.join(UPLOAD_DIR, f.storedName);
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
    });
    delete transfers[code];
    return res.status(404).json({ error: 'Transfer expired.' });
  }

  res.json({
    code,
    files: t.files.map(({ id, originalName, size, mimetype }) => ({
      id, originalName, size, mimetype
    })),
    expires: t.expires
  });
});

// ── DOWNLOAD SINGLE FILE ──
app.get('/api/download/:code/:fileId', (req, res) => {
  const code = req.params.code.toUpperCase().trim();
  const t = transfers[code];
  if (!t || t.expires < Date.now()) return res.status(404).json({ error: 'Not found.' });

  const file = t.files.find(f => f.id === req.params.fileId);
  if (!file) return res.status(404).json({ error: 'File not found.' });

  const fp = path.join(UPLOAD_DIR, file.storedName);
  if (!fs.existsSync(fp)) return res.status(404).json({ error: 'File missing from storage.' });

  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.originalName)}"`);
  res.setHeader('Content-Type', file.mimetype || 'application/octet-stream');
  res.sendFile(fp);
});

app.listen(PORT, () => console.log(`BeamIt server running on port ${PORT}`));
