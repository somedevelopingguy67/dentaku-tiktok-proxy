const express = require('express');
const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// CORS — allow the Cloudflare worker to call this
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Accept, Cookie');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const TIKWM_HEADERS = {
  'Content-Type': 'application/x-www-form-urlencoded',
  'Accept': 'application/json, text/plain, */*',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
  'Referer': 'https://www.tikwm.com/',
  'Origin': 'https://www.tikwm.com',
};

const ALLOWED_DOMAINS = ['tiktokcdn', 'tiktok.com', 'tikwm.com', 'muscdn.com', 'akamaized.net', 'byteimg.com', 'pstatp.com', 'ibytedtos.com'];

// TikTok search
app.post('/api/tiktok/search', async (req, res) => {
  try {
    const { searchTerm, count = 16, cursor = 0 } = req.body;
    if (!searchTerm) return res.status(400).json({ success: false, error: 'searchTerm required' });
    const params = new URLSearchParams({ keywords: searchTerm.trim(), count: String(count), cursor: String(cursor), hd: '1' });
    const r = await fetch('https://www.tikwm.com/api/feed/search/', {
      method: 'POST', headers: TIKWM_HEADERS, body: params.toString(),
      signal: AbortSignal.timeout(12000),
    });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { return res.status(502).json({ success: false, error: 'Bad response from TikTok.' }); }
    if (data.code !== 0 || !Array.isArray(data.data?.videos)) return res.status(502).json({ success: false, error: data.msg || 'No results.' });
    const videos = data.data.videos.map(v => ({
      id: v.video_id || v.id, title: v.title || 'TikTok Video', cover: v.cover, duration: v.duration,
      playUrl: `/api/tiktok/video-proxy?url=${encodeURIComponent(v.play)}`,
      author: { id: v.author?.id, username: v.author?.unique_id, nickname: v.author?.nickname, avatar: v.author?.avatar },
      likes: v.digg_count, comments: v.comment_count, shares: v.share_count, views: v.play_count,
    }));
    res.json({ success: true, videos, hasMore: !!data.data.has_more, nextCursor: data.data.cursor ?? 0 });
  } catch (e) { res.status(502).json({ success: false, error: 'TikTok search failed.' }); }
});

// Video by ID
app.get('/api/tiktok/video-by-id', async (req, res) => {
  try {
    const { id } = req.query;
    if (!id) return res.status(400).json({ success: false, error: 'id required' });
    const r = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent('https://www.tiktok.com/@x/video/' + id)}&hd=1`, {
      headers: { 'User-Agent': TIKWM_HEADERS['User-Agent'] }, signal: AbortSignal.timeout(10000),
    });
    const data = await r.json();
    if (data.code !== 0 || !data.data) return res.status(404).json({ success: false, error: 'Not found.' });
    const v = data.data;
    res.json({ success: true, video: {
      id: v.id, title: v.title || 'TikTok Video', cover: v.cover, duration: v.duration,
      playUrl: `/api/tiktok/video-proxy?url=${encodeURIComponent(v.play)}`,
      author: { id: v.author?.id, username: v.author?.unique_id, nickname: v.author?.nickname, avatar: v.author?.avatar },
      likes: v.digg_count, comments: v.comment_count,
    }});
  } catch { res.status(502).json({ success: false, error: 'Failed.' }); }
});

// Comments
app.get('/api/tiktok/comments', async (req, res) => {
  try {
    const { video_id, username = '', cursor = '0' } = req.query;
    if (!video_id) return res.status(400).json({ success: false, error: 'video_id required' });
    const params = new URLSearchParams({ video_id, unique_id: username, count: '20', cursor });
    const r = await fetch(`https://www.tikwm.com/api/comments/list?${params}`, {
      headers: { 'User-Agent': TIKWM_HEADERS['User-Agent'] }, signal: AbortSignal.timeout(10000),
    });
    const data = await r.json();
    res.json({ success: true, comments: data.data?.comments || [], hasMore: !!data.data?.has_more, nextCursor: data.data?.cursor ?? 0 });
  } catch { res.json({ success: false, comments: [] }); }
});

// Image proxy
app.get('/api/tiktok/image-proxy', async (req, res) => {
  try {
    const { url } = req.query;
    if (!url) return res.status(400).send('url required');
    let parsed; try { parsed = new URL(url); } catch { return res.status(400).send('Invalid URL'); }
    if (!ALLOWED_DOMAINS.some(d => parsed.hostname.includes(d))) return res.status(403).send('Domain not allowed');
    const r = await fetch(url, { headers: { 'User-Agent': TIKWM_HEADERS['User-Agent'] }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return res.status(r.status).send('Upstream error');
    const ct = r.headers.get('content-type') || 'image/jpeg';
    res.set('Content-Type', ct).set('Cache-Control', 'public, max-age=86400');
    const buf = Buffer.from(await r.arrayBuffer());
    res.send(buf);
  } catch { res.status(502).send('Failed'); }
});

// Video proxy
app.get('/api/tiktok/video-proxy', async (req, res) => {
  try {
    const { url } = req.query;
    if (!url) return res.status(400).send('url required');
    let parsed; try { parsed = new URL(url); } catch { return res.status(400).send('Invalid URL'); }
    if (!ALLOWED_DOMAINS.some(d => parsed.hostname.includes(d))) return res.status(403).send('Domain not allowed');
    const headers = { 'User-Agent': TIKWM_HEADERS['User-Agent'], 'Referer': 'https://www.tiktok.com/' };
    if (req.headers.range) headers['Range'] = req.headers.range;
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
    const ct = r.headers.get('content-type') || 'video/mp4';
    res.set('Content-Type', ct).set('Access-Control-Allow-Origin', '*').set('Cache-Control', 'public, max-age=3600');
    const cl = r.headers.get('content-length');
    const cr = r.headers.get('content-range');
    if (cl) res.set('Content-Length', cl);
    if (cr) res.set('Content-Range', cr);
    res.status(r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    res.send(buf);
  } catch { res.status(502).send('Failed'); }
});

// Keepalive ping (prevents Render free tier from sleeping)
app.get('/ping', (req, res) => res.send('ok'));

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`TikTok proxy running on port ${PORT}`));
