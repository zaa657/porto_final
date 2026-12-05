// shortcut: single JSON document on textdb.dev (last-write-wins on simultaneous posts, 100 comments max), upgrade to Firestore/Postgres if high concurrency is needed
const STORE_URL =
  process.env.COMMENTS_TEXTDB_URL ||
  'https://textdb.dev/api/data/ejaathala-comments-a389fc0c-1c4e-420b-b3bb-f8d10084128a';
const LIVE_SSE_TOPIC = 'thalaa-porto-comments-live-v2';
const VALID_PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

function sanitizeComments(list) {
  if (!Array.isArray(list)) return [];
  const map = new Map();
  for (const item of list) {
    if (
      item &&
      typeof item.id === 'string' &&
      typeof item.name === 'string' &&
      typeof item.message === 'string' &&
      item.name.trim() &&
      item.message.trim()
    ) {
      map.set(item.id, {
        id: item.id,
        name: item.name.trim().slice(0, 50),
        message: item.message.trim().slice(0, 500),
        photo:
          typeof item.photo === 'string' &&
          item.photo.length <= 12000 &&
          VALID_PHOTO_RE.test(item.photo)
            ? item.photo
            : '',
        createdAt: item.createdAt || new Date(0).toISOString(),
      });
    }
  }
  return Array.from(map.values())
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
    .slice(0, 100);
}

async function fetchStoredComments() {
  const res = await fetch(STORE_URL, { cache: 'no-store' });
  if (res.status === 404) return [];
  if (!res.ok) {
    throw new Error(`Storage read failed (${res.status})`);
  }
  const raw = (await res.text()).trim();
  if (!raw) return [];
  let parsed = JSON.parse(raw);
  if (typeof parsed === 'string') {
    parsed = parsed ? JSON.parse(parsed) : { comments: [] };
  }
  return sanitizeComments(parsed?.comments);
}

async function saveStoredComments(comments) {
  const res = await fetch(STORE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ comments }),
  });
  if (!res.ok) {
    throw new Error(`Storage write failed (${res.status})`);
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method === 'GET') {
    try {
      const comments = await fetchStoredComments();
      return res.status(200).json({ comments });
    } catch {
      return res.status(502).json({ error: 'Gagal memuat komentar publik.' });
    }
  }

  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      const name = String(body?.name || '').trim().slice(0, 50);
      const message = String(body?.message || '').trim().slice(0, 500);
      const rawPhoto = String(body?.photo || '');

      if (!name || !message) {
        return res.status(400).json({ error: 'Nama dan komentar wajib diisi.' });
      }
      if (rawPhoto && (rawPhoto.length > 12000 || !VALID_PHOTO_RE.test(rawPhoto))) {
        return res.status(400).json({ error: 'Format atau ukuran foto profil tidak valid.' });
      }

      const newComment = {
        id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name,
        message,
        photo: rawPhoto,
        createdAt: new Date().toISOString(),
      };

      const existing = await fetchStoredComments();
      const updated = sanitizeComments([newComment, ...existing]);
      await saveStoredComments(updated);

      const livePayload = JSON.stringify(newComment);
      fetch(`https://ntfy.sh/${LIVE_SSE_TOPIC}`, {
        method: 'POST',
        body:
          livePayload.length <= 3800
            ? livePayload
            : JSON.stringify({ ...newComment, photo: '' }),
      }).catch(() => {});

      return res.status(200).json({ comment: newComment, comments: updated });
    } catch {
      return res.status(502).json({ error: 'Gagal menyimpan komentar. Silakan coba lagi.' });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
