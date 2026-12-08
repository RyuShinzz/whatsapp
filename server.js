const express = require('express'), multer = require('multer');
const { execFile } = require('child_process');
const crypto = require('crypto'), fs = require('fs'), path = require('path');
const DIR = '/tmp/hd', TTL = 30 * 60e3, jobs = new Map();
fs.rmSync(DIR, { recursive: true, force: true }); fs.mkdirSync(DIR, { recursive: true });
const app = express();
const upload = multer({ dest: DIR, limits: { fileSize: 200 * 1024 * 1024, files: 1 } });
app.use(express.json({ limit: '10kb' }));
app.get('/', (_, res) => res.sendFile(path.join(__dirname, 'index.html')));

const ff = (i, o, args) => ['ffmpeg', ['-y', '-protocol_whitelist', 'file',
  '-format_whitelist', 'mov,matroska,webm,avi,gif,jpeg_pipe,png_pipe,webp_pipe',
  '-i', i, ...args, o]];
const MODES = {
  status: ['mp4', ['-vf', "scale='if(gt(iw,ih),-2,min(720,iw))':'if(gt(iw,ih),min(720,ih),-2)'",
    '-fpsmax', '30', '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-crf', '20',
    '-maxrate', '4M', '-bufsize', '8M', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart']],
  mp3: ['mp3', ['-vn', '-b:a', '192k']],
  gif: ['gif', ['-t', '10', '-vf', 'fps=12,scale=480:-2']],
  photo: ['jpg', ['-vf', "scale='min(iw*2,4096)':-2:flags=lanczos,unsharp=5:5:0.8", '-frames:v', '1', '-q:v', '2']],
  jpg: ['jpg', ['-frames:v', '1', '-q:v', '2']],
  png: ['png', ['-frames:v', '1']],
  webp: ['webp', ['-frames:v', '1', '-quality', '90']]
};
const allowed = u => { try { const x = new URL(u);
  return x.protocol === 'https:' && /(^|\.)(youtube\.com|youtu\.be|tiktok\.com)$/.test(x.hostname);
} catch { return false; } };

let active = 0;
app.post('/api/job/:mode', upload.single('file'), (req, res) => {
  const mode = req.params.mode, input = req.file?.path, url = req.body?.url;
  const drop = () => input && fs.rm(input, () => {});
  const fail = (c, error) => { drop(); res.status(c).json({ error }); };
  const isDl = mode === 'dlvideo' || mode === 'dlmp3';
  if (isDl ? !allowed(url) : !Object.hasOwn(MODES, mode) || !input)
    return fail(400, isDl ? 'Masukkan link YouTube atau TikTok yang valid.' : 'Pilih file dulu.');
  if (active >= 2) return fail(429, 'Server sedang sibuk, coba sebentar lagi.');
  const id = crypto.randomBytes(5).toString('hex').toUpperCase();
  const ext = isDl ? (mode === 'dlmp3' ? 'mp3' : 'mp4') : MODES[mode][0];
  const out = path.join(DIR, `${id}.${ext}`);
  const [cmd, args] = isDl ? ['yt-dlp', ['--no-playlist', '--max-filesize', '200M', '--js-runtimes', 'node',
    ...(mode === 'dlmp3' ? ['-x', '--audio-format', 'mp3']
      : ['-f', 'bv*[height<=1080]+ba/b', '-S', 'vcodec:h264', '--merge-output-format', 'mp4']),
    '-o', path.join(DIR, `${id}.%(ext)s`), '--', url]] : ff(input, out, MODES[mode][1]);
  const job = { state: 'proses', mode, out };
  jobs.set(id, job); active++;
  execFile(cmd, args, { timeout: 10 * 60e3, maxBuffer: 20e6 }, (err, _, stderr) => {
    active--; drop();
    job.state = !err && fs.existsSync(out) ? 'selesai' : 'gagal';
    if (job.state === 'gagal') console.error(stderr);
    setTimeout(() => { jobs.delete(id); fs.rm(out, () => {}); }, TTL);
  });
  res.json({ id });
});
const send = (res, j) => j?.state === 'selesai' ? res.download(j.out) : res.status(404).json({ error: 'Tidak ditemukan' });
app.get('/api/job/:id', (req, res) => res.json({ state: jobs.get(req.params.id)?.state || 'gagal' }));
app.get('/file/:id', (req, res) => send(res, jobs.get(req.params.id)));
app.get('/api/config', (_, res) => res.json({ bot: process.env.BOT_NUMBER || '' }));
app.get('/api/bot/:token', (req, res) => {
  if (!process.env.BOT_KEY || req.get('x-bot-key') !== process.env.BOT_KEY) return res.sendStatus(401);
  const j = jobs.get(req.params.token.toUpperCase());
  send(res, j?.mode === 'status' ? j : null);
});
app.use((err, req, res, next) => res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File maksimal 200 MB.' : 'Upload gagal.' }));
app.listen(8080, '0.0.0.0');
