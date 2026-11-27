const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const urlModule = require('url');

// Auto-discover ffmpeg binary (supports ffmpeg-static if installed or system ffmpeg)
let ffmpegPath = null;
try {
  ffmpegPath = require('ffmpeg-static');
} catch (_) {
  const candidates = [
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    '/usr/bin/ffmpeg',
    path.join(process.env.HOME || '', '.local/bin/ffmpeg'),
    path.join(process.env.HOME || '', 'opt/anaconda3/bin/ffmpeg')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      ffmpegPath = c;
      break;
    }
  }
}

// Auto-discover yt-dlp binary
const YTDLP_CANDIDATES = [
  path.join(process.env.HOME || '', '.local/bin/yt-dlp'),
  '/opt/homebrew/bin/yt-dlp',
  '/usr/local/bin/yt-dlp',
  'yt-dlp'
];

let ytdlpPath = null;
for (const c of YTDLP_CANDIDATES) {
  if (c !== 'yt-dlp' && fs.existsSync(c)) {
    ytdlpPath = c;
    break;
  }
}
if (!ytdlpPath && !process.env.VERCEL && !process.env.AWS_LAMBDA_FUNCTION_NAME) {
  ytdlpPath = 'yt-dlp';
}

const PORT = process.env.PORT || 3456;
const PUBLIC_DIR = path.join(__dirname, 'public');
const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const DOWNLOAD_DIR = IS_SERVERLESS
  ? path.join('/tmp', 'imba-downloads')
  : path.join(__dirname, 'downloads');
const HISTORY_FILE = path.join(DOWNLOAD_DIR, 'history.json');

try {
  if (!fs.existsSync(DOWNLOAD_DIR)) {
    fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  }
} catch (_) {}

// Load persistent history
let downloadHistory = [];
try {
  if (fs.existsSync(HISTORY_FILE)) {
    downloadHistory = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
  }
} catch (_) {
  downloadHistory = [];
}

function saveHistory() {
  try {
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(downloadHistory.slice(0, 100), null, 2), 'utf8');
  } catch (_) {}
}

// Active jobs registry
const jobs = new Map();

// Restore completed jobs from history so they can still be streamed/downloaded
for (const item of downloadHistory) {
  if (item.filePath && fs.existsSync(item.filePath)) {
    jobs.set(item.id, {
      ...item,
      status: 'completed',
      progress: 100,
      listeners: new Set()
    });
  }
}

// Cleanup old temporary job folders (older than 12 hours) — only in long-running server mode
if (!IS_SERVERLESS) {
  setInterval(() => {
    try {
      const now = Date.now();
      for (const [id, job] of jobs.entries()) {
        if (now - job.createdAt > 12 * 60 * 60 * 1000) {
          if (job.filePath && fs.existsSync(job.filePath)) {
            try { fs.unlinkSync(job.filePath); } catch (_) {}
          }
          jobs.delete(id);
        }
      }
    } catch (_) {}
  }, 30 * 60 * 1000);
}

function detectPlatform(input) {
  const u = (input || '').toLowerCase();
  if (u.includes('youtube.com') || u.includes('youtu.be')) return { id: 'youtube', name: 'YouTube', icon: 'youtube' };
  if (u.includes('instagram.com')) return { id: 'instagram', name: 'Instagram Story / Reels', icon: 'instagram' };
  if (u.includes('tiktok.com')) return { id: 'tiktok', name: 'TikTok', icon: 'tiktok' };
  if (u.includes('twitter.com') || u.includes('x.com')) return { id: 'twitter', name: 'X / Twitter', icon: 'twitter' };
  if (u.includes('facebook.com') || u.includes('fb.watch')) return { id: 'facebook', name: 'Facebook', icon: 'facebook' };
  if (u.includes('soundcloud.com')) return { id: 'soundcloud', name: 'SoundCloud', icon: 'soundcloud' };
  if (u.includes('twitch.tv')) return { id: 'twitch', name: 'Twitch', icon: 'twitch' };
  if (u.includes('vimeo.com')) return { id: 'vimeo', name: 'Vimeo', icon: 'vimeo' };
  return { id: 'universal', name: 'Universal Media', icon: 'globe' };
}

// Normalize user input: URL, @username (StorySaver mode), or search query
function normalizeTargetInput(rawInput, platformHint = 'auto') {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return { type: 'invalid', target: '' };

  if (/^https?:\/\//i.test(trimmed)) {
    return { type: 'url', target: trimmed };
  }

  // Handle @username or username in StorySaver mode
  if (trimmed.startsWith('@') || platformHint === 'instagram' || platformHint === 'tiktok') {
    const handle = trimmed.replace(/^@/, '');
    if (platformHint === 'tiktok') {
      return { type: 'url', target: `https://www.tiktok.com/@${handle}` };
    }
    if (platformHint === 'instagram') {
      return { type: 'url', target: `https://www.instagram.com/${handle}/` };
    }
    // Default @username to YouTube handle or TikTok/IG if specified
    return { type: 'url', target: `https://www.youtube.com/@${handle}` };
  }

  // Otherwise treat as YouTube Search query
  return { type: 'search', target: `ytsearch10:${trimmed}` };
}

// Pure-JS Cloud Analyzer Fallback (runs on Vercel / Serverless when yt-dlp binary is not installed)
function extractYouTubeId(input) {
  const m = (input || '').match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

async function fetchYouTubeCloudInfo(targetUrl) {
  const videoId = extractYouTubeId(targetUrl);
  if (!videoId) return null;

  const res = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9'
    }
  });
  if (!res.ok) return null;
  const html = await res.text();

  const match = html.match(/ytInitialPlayerResponse\s*=\s*(\{[\s\S]*?\});\s*(?:var|const|let|<\/script>)/);
  if (!match) return null;

  let playerData;
  try {
    playerData = JSON.parse(match[1]);
  } catch (_) {
    return null;
  }

  const vd = playerData.videoDetails || {};
  const sd = playerData.streamingData || {};
  const combined = [...(sd.formats || []), ...(sd.adaptiveFormats || [])];

  const formats = combined.map((f) => {
    const mime = f.mimeType || '';
    const isVideo = mime.startsWith('video/');
    const isAudio = mime.startsWith('audio/');
    const extMatch = mime.match(/\/([a-z0-9]+)/i);
    return {
      format_id: String(f.itag || ''),
      height: f.height || 0,
      width: f.width || 0,
      fps: f.fps || 30,
      ext: extMatch ? extMatch[1] : (isVideo ? 'mp4' : 'm4a'),
      vcodec: isVideo ? (mime.split('codecs="')[1]?.split('"')[0] || 'avc1') : 'none',
      acodec: isAudio || (sd.formats || []).includes(f) ? 'mp4a' : 'none',
      filesize: f.contentLength ? Number(f.contentLength) : 0,
      tbr: f.bitrate ? Math.round(f.bitrate / 1000) : 0,
      url: f.url || null
    };
  });

  const thumbs = vd.thumbnail?.thumbnails || [];
  return {
    id: vd.videoId || videoId,
    title: vd.title || 'YouTube Video',
    uploader: vd.author || 'YouTube',
    duration: Number(vd.lengthSeconds || 0),
    view_count: Number(vd.viewCount || 0),
    thumbnail: thumbs.length ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`,
    thumbnails: thumbs,
    webpage_url: `https://www.youtube.com/watch?v=${videoId}`,
    formats
  };
}

async function fetchYouTubeCloudSearch(query) {
  const res = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9'
    }
  });
  if (!res.ok) return null;
  const html = await res.text();
  const match = html.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
  if (!match) return null;

  try {
    const data = JSON.parse(match[1]);
    const sections = data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
    const entries = [];
    for (const sec of sections) {
      const items = sec?.itemSectionRenderer?.contents || [];
      for (const item of items) {
        const vr = item.videoRenderer;
        if (!vr || !vr.videoId) continue;
        entries.push({
          id: vr.videoId,
          title: vr.title?.runs?.[0]?.text || 'YouTube Video',
          url: `https://www.youtube.com/watch?v=${vr.videoId}`,
          duration: 0,
          uploader: vr.ownerText?.runs?.[0]?.text || 'YouTube',
          thumbnail: `https://i.ytimg.com/vi/${vr.videoId}/hqdefault.jpg`
        });
        if (entries.length >= 12) break;
      }
      if (entries.length >= 12) break;
    }
    return {
      _type: 'playlist',
      id: 'search',
      title: `Hasil Pencarian: "${query}"`,
      entries
    };
  } catch (_) {
    return null;
  }
}

async function fetchCloudFallbackInfo(targetUrl, rawInput, normalizedType) {
  if (normalizedType === 'search') {
    const res = await fetchYouTubeCloudSearch(rawInput);
    if (res) return { info: res, effectiveUrl: targetUrl, referer: '' };
  }

  const ytInfo = await fetchYouTubeCloudInfo(targetUrl);
  if (ytInfo) {
    return { info: ytInfo, effectiveUrl: targetUrl, referer: '' };
  }

  const sniffed = await universalPageSniff(targetUrl);
  if (sniffed && sniffed.primaryStream) {
    return {
      info: {
        id: crypto.randomBytes(6).toString('hex'),
        title: sniffed.title,
        thumbnail: sniffed.thumbnail,
        uploader: new URL(targetUrl).hostname,
        duration: 0,
        formats: [
          { format_id: 'best', height: 1080, width: 1920, fps: 30, ext: 'mp4', vcodec: 'h264', acodec: 'aac', url: sniffed.primaryStream },
          { format_id: '720p', height: 720, width: 1280, fps: 30, ext: 'mp4', vcodec: 'h264', acodec: 'aac', url: sniffed.primaryStream }
        ]
      },
      effectiveUrl: sniffed.primaryStream,
      referer: sniffed.referer,
      sniffedMeta: sniffed
    };
  }

  // Try Cobalt public media API fallback for Instagram / TikTok / X / YouTube
  try {
    const cobaltRes = await fetch('https://api.cobalt.tools/', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ url: targetUrl })
    });
    if (cobaltRes.ok) {
      const cData = await cobaltRes.json();
      if (cData && (cData.url || (Array.isArray(cData.picker) && cData.picker.length))) {
        const directUrl = cData.url || cData.picker[0].url;
        return {
          info: {
            id: crypto.randomBytes(6).toString('hex'),
            title: cData.filename || 'Cloud Media',
            thumbnail: cData.picker?.[0]?.thumb || null,
            uploader: new URL(targetUrl).hostname,
            duration: 0,
            formats: [
              { format_id: 'best', height: 1080, width: 1920, fps: 30, ext: 'mp4', vcodec: 'h264', acodec: 'aac', url: directUrl }
            ]
          },
          effectiveUrl: directUrl,
          referer: targetUrl
        };
      }
    }
  } catch (_) {}

  return null;
}

function runYtdlpJson(args) {
  return new Promise((resolve, reject) => {
    if (!ytdlpPath) {
      return reject(new Error('YTDLP_UNAVAILABLE'));
    }
    const proc = spawn(ytdlpPath, args, {
      env: {
        ...process.env,
        PATH: `${process.env.PATH}:/usr/local/bin:/opt/homebrew/bin:${path.join(process.env.HOME || '', '.local/bin')}`
      }
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    proc.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

    proc.on('error', (err) => {
      reject(new Error(`Gagal menjalankan yt-dlp: ${err.message}`));
    });

    proc.on('close', (code) => {
      const cleanedOut = stdout.trim();
      if (code !== 0 && !cleanedOut) {
        const lastErr = stderr.trim().split('\n').filter(Boolean).pop() || `yt-dlp keluar dengan kode ${code}`;
        return reject(new Error(lastErr));
      }
      try {
        // Handle multi-line JSON output gracefully (take the last valid JSON line or full object)
        let data;
        try {
          data = JSON.parse(cleanedOut);
        } catch (_) {
          const lines = cleanedOut.split(/\r?\n/).filter(l => l.trim().startsWith('{'));
          if (lines.length > 0) {
            data = JSON.parse(lines[lines.length - 1]);
          } else {
            throw new Error('Invalid JSON');
          }
        }
        resolve(data);
      } catch (_) {
        const detail = stderr.trim().split('\n').filter(Boolean).pop() || '';
        reject(new Error(`Gagal membaca metadata media. ${detail}`.trim()));
      }
    });
  });
}

// Universal Stream Sniffer Fallback (for HLS .m3u8, MP4, WebM on any site like MissAV, Dailymotion, embed sites, etc.)
async function universalPageSniff(targetUrl) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    const res = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,id;q=0.8',
        'Referer': targetUrl
      },
      signal: controller.signal
    });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const html = await res.text();

    // Extract page title
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const ogTitleMatch = html.match(/property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
    const title = (ogTitleMatch?.[1] || titleMatch?.[1] || 'Universal Video').trim();

    // Extract thumbnail
    const ogImgMatch = html.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i);
    const thumbnail = ogImgMatch?.[1] || null;

    // 1. Direct m3u8 / mp4 / webm URLs in HTML/scripts
    const streamRegex = /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4|webm)(?:\?[^\s"'<>\\]*)?/gi;
    const foundStreams = Array.from(new Set((html.match(streamRegex) || []).map(u => u.replace(/\\\//g, '/'))));

    // 2. MissAV / surrit / nineyu / packed JS UUID playlist detection
    const uuidMatch = html.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    if (uuidMatch && (targetUrl.toLowerCase().includes('missav') || html.includes('surrit') || html.includes('nineyu'))) {
      const uuid = uuidMatch[1];
      foundStreams.unshift(`https://surrit.com/${uuid}/playlist.m3u8`);
    }

    // 3. Unpack eval(function(p,a,c,k,e,d)...) if present (common on MissAV & streaming sites)
    const packedMatch = html.match(/eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('([\s\S]*?)',(\d+),(\d+),'([^']+)'\.split\('\|'\)/);
    if (packedMatch) {
      try {
        let p = packedMatch[1];
        const a = parseInt(packedMatch[2], 10);
        let c = parseInt(packedMatch[3], 10);
        const k = packedMatch[4].split('|');
        const eFn = (n) => (n < a ? '' : eFn(parseInt(n / a, 10))) + ((n = n % a) > 35 ? String.fromCharCode(n + 29) : n.toString(36));
        while (c--) {
          if (k[c]) {
            p = p.replace(new RegExp('\\b' + eFn(c) + '\\b', 'g'), k[c]);
          }
        }
        const unpackedStreams = p.match(/https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>\\]*)?/gi) || [];
        for (const s of unpackedStreams) {
          const cleanS = s.replace(/\\\//g, '/');
          if (!foundStreams.includes(cleanS)) foundStreams.unshift(cleanS);
        }
      } catch (_) {}
    }

    if (foundStreams.length === 0) return null;

    return {
      title,
      thumbnail,
      primaryStream: foundStreams[0],
      allStreams: foundStreams.slice(0, 6),
      referer: targetUrl
    };
  } catch (_) {
    return null;
  }
}

function fetchMediaInfo(targetUrl, cookiesFromBrowser = '', isPlaylistOrSearch = false, referer = '') {
  const args = [
    '--dump-single-json',
    '--no-warnings',
    '--no-check-certificates',
    '--ignore-errors',
    '--socket-timeout', '15',
    '--user-agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
  ];
  if (referer) {
    args.push('--referer', referer);
  }
  if (isPlaylistOrSearch) {
    args.push('--flat-playlist');
  } else {
    args.push('--no-playlist');
  }
  if (cookiesFromBrowser && cookiesFromBrowser !== 'none') {
    args.push('--cookies-from-browser', cookiesFromBrowser);
  }
  args.push(targetUrl);
  return runYtdlpJson(args);
}

function formatBytes(bytes) {
  if (!bytes || isNaN(bytes)) return null;
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let val = Number(bytes);
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(val >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function buildFormatCapabilities(info) {
  const rawFormats = Array.isArray(info.formats) ? info.formats : [];

  let bestAudioBytes = 0;
  for (const f of rawFormats) {
    if (f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none')) {
      const sz = f.filesize || f.filesize_approx || 0;
      if (sz > bestAudioBytes) bestAudioBytes = sz;
    }
  }

  const resolutionMap = new Map();

  for (const f of rawFormats) {
    if (!f.vcodec || f.vcodec === 'none') continue;
    const h = f.height || 0;
    const w = f.width || 0;
    if (!h) continue;

    const existing = resolutionMap.get(h);
    const size = (f.filesize || f.filesize_approx || 0) + (f.acodec === 'none' ? bestAudioBytes : 0);
    const fps = f.fps || 30;
    const tbr = f.tbr || 0;

    if (!existing || tbr > existing.tbr || size > existing.rawSize) {
      let badge = `${h}p`;
      if (h >= 4320) badge = '8K Ultra HD';
      else if (h >= 2160) badge = '4K UHD';
      else if (h >= 1440) badge = '2K QHD';
      else if (h >= 1080) badge = 'Full HD 1080p';
      else if (h >= 720) badge = 'HD 720p';
      else if (h >= 480) badge = 'SD 480p';
      else if (h >= 360) badge = '360p';

      resolutionMap.set(h, {
        height: h,
        width: w,
        fps: Math.round(fps),
        label: badge,
        ext: f.ext || 'mp4',
        vcodec: (f.vcodec || '').split('.')[0],
        hasAudio: Boolean(f.acodec && f.acodec !== 'none'),
        rawSize: size,
        sizeFormatted: formatBytes(size),
        tbr,
        formatId: f.format_id
      });
    }
  }

  const videoResolutions = Array.from(resolutionMap.values()).sort((a, b) => b.height - a.height);

  const duration = info.duration || 0;
  const audioPresets = [
    {
      id: 'wav-32bit',
      format: 'wav',
      quality: '32-bit Float / 96kHz Mastering WAV',
      badge: '32-BIT FLOAT',
      bitrate: '6144 kbps',
      sampleRate: '96000',
      bitDepth: '32',
      estimatedSize: duration ? formatBytes(duration * 768000) : 'Ultra Master',
      desc: 'Uncompressed 32-bit Floating Point 96kHz — Standar tertinggi mastering studio & audiophile'
    },
    {
      id: 'wav-24bit',
      format: 'wav',
      quality: '24-bit / 48kHz Studio Lossless',
      badge: 'STUDIO WAV',
      bitrate: '2304 kbps',
      sampleRate: '48000',
      bitDepth: '24',
      estimatedSize: duration ? formatBytes(duration * 288000) : 'Lossless Max',
      desc: 'Uncompressed PCM 24-bit Studio Master (Ideal untuk produksi musik, DAW & video editing)'
    },
    {
      id: 'wav-16bit',
      format: 'wav',
      quality: '16-bit / 44.1kHz CD Lossless',
      badge: 'CD WAV',
      bitrate: '1411 kbps',
      sampleRate: '44100',
      bitDepth: '16',
      estimatedSize: duration ? formatBytes(duration * 176400) : 'Lossless CD',
      desc: 'Standard CD Quality Uncompressed PCM WAV (1411 kbps, kompatibel di semua perangkat)'
    },
    {
      id: 'flac',
      format: 'flac',
      quality: 'FLAC Lossless Audio',
      badge: 'LOSSLESS',
      bitrate: '~900 kbps',
      sampleRate: '48000',
      estimatedSize: duration ? formatBytes(duration * 110000) : 'Lossless',
      desc: 'Free Lossless Audio Codec — Kualitas setara WAV dengan ukuran file 40% lebih hemat'
    },
    {
      id: 'alac',
      format: 'm4a',
      quality: 'Apple Lossless (ALAC)',
      badge: 'APPLE LOSSLESS',
      bitrate: '~950 kbps',
      sampleRate: '48000',
      estimatedSize: duration ? formatBytes(duration * 115000) : 'ALAC',
      desc: 'Apple Lossless Audio Codec (.m4a) — Lossless native untuk macOS, iPhone, iPad & iTunes'
    },
    {
      id: 'mp3-320',
      format: 'mp3',
      quality: 'MP3 320 kbps Extreme',
      badge: 'MAX MP3',
      bitrate: '320k',
      sampleRate: '48000',
      estimatedSize: duration ? formatBytes(duration * 40000) : 'High Quality',
      desc: 'Kualitas tertinggi format MP3 (CBR 320 kbps) lengkap dengan ID3 Tag & Cover Art'
    },
    {
      id: 'mp3-256',
      format: 'mp3',
      quality: 'MP3 256 kbps High',
      badge: 'HIGH',
      bitrate: '256k',
      sampleRate: '44100',
      estimatedSize: duration ? formatBytes(duration * 32000) : 'High',
      desc: 'Kualitas tinggi yang seimbang antara kejernihan suara dan ukuran file'
    },
    {
      id: 'mp3-192',
      format: 'mp3',
      quality: 'MP3 192 kbps Standard',
      badge: 'STANDARD',
      bitrate: '192k',
      sampleRate: '44100',
      estimatedSize: duration ? formatBytes(duration * 24000) : 'Standard',
      desc: 'Kualitas standar jernih untuk mendengarkan sehari-hari atau podcast'
    },
    {
      id: 'mp3-128',
      format: 'mp3',
      quality: 'MP3 128 kbps Compact',
      badge: 'COMPACT',
      bitrate: '128k',
      sampleRate: '44100',
      estimatedSize: duration ? formatBytes(duration * 16000) : 'Compact',
      desc: 'Ukuran file sangat ringan, cocok untuk rekaman suara atau hemat penyimpanan'
    },
    {
      id: 'm4a',
      format: 'm4a',
      quality: 'M4A / AAC 256 kbps',
      badge: 'APPLE AAC',
      bitrate: '256k',
      sampleRate: '48000',
      estimatedSize: duration ? formatBytes(duration * 32000) : 'AAC High',
      desc: 'Format audio native Apple / iTunes dengan efisiensi kompresi modern'
    },
    {
      id: 'opus',
      format: 'opus',
      quality: 'Opus 160 kbps VBR Ultra',
      badge: 'OPUS',
      bitrate: '160k',
      sampleRate: '48000',
      estimatedSize: duration ? formatBytes(duration * 22000) : 'Opus',
      desc: 'Codec audio paling efisien dari stream asli YouTube tanpa kehilangan detail'
    }
  ];

  // Extract available subtitles
  const subtitles = [];
  const rawSubs = { ...(info. automatic_captions || {}), ...(info.subtitles || {}) };
  const priorityLangs = ['id', 'en', 'en-US', 'ja', 'ko', 'es', 'ar'];
  for (const lang of priorityLangs) {
    if (rawSubs[lang]) {
      subtitles.push({
        lang,
        name: rawSubs[lang][0]?.name || lang.toUpperCase(),
        isAuto: Boolean(!info.subtitles?.[lang])
      });
    }
  }

  return { videoResolutions, audioPresets, subtitles };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString();
      if (raw.length > 5 * 1024 * 1024) {
        reject(new Error('Payload terlalu besar'));
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (_) {
        reject(new Error('JSON tidak valid'));
      }
    });
    req.on('error', reject);
  });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.opus': 'audio/ogg'
};

const handleRequest = async (req, res) => {
  const parsedUrl = urlModule.parse(req.url, true);
  const pathname = parsedUrl.pathname || '/';

  // CORS Preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    return res.end();
  }

  // API: Engine status
  if (req.method === 'GET' && pathname === '/api/status') {
    return sendJson(res, 200, {
      ok: true,
      ytdlp: ytdlpPath,
      ffmpeg: ffmpegPath || null,
      hasFfmpeg: Boolean(ffmpegPath),
      historyCount: downloadHistory.length
    });
  }

  // API: Get Download History
  if (req.method === 'GET' && pathname === '/api/history') {
    const validHistory = downloadHistory.map(item => ({
      ...item,
      exists: Boolean(item.filePath && fs.existsSync(item.filePath)),
      fileSizeFormatted: formatBytes(item.fileSize)
    }));
    return sendJson(res, 200, { items: validHistory });
  }

  // API: Clear Download History
  if (req.method === 'DELETE' && pathname === '/api/history') {
    downloadHistory = [];
    saveHistory();
    return sendJson(res, 200, { ok: true });
  }

  // API: Direct Search (YouTube / Music / Video Keyword Search)
  if (req.method === 'POST' && pathname === '/api/search') {
    try {
      const body = await readJsonBody(req);
      const { query, limit = 10 } = body || {};
      if (!query || !query.trim()) {
        return sendJson(res, 400, { error: 'Masukkan kata kunci pencarian.' });
      }
      const searchTarget = `ytsearch${Math.min(20, Number(limit) || 10)}:${query.trim()}`;
      const info = await fetchMediaInfo(searchTarget);
      const entries = (info.entries || []).map((e, idx) => ({
        id: e.id || `res-${idx}`,
        title: e.title || `Video #${idx + 1}`,
        url: e.url || e.webpage_url || (e.id ? `https://www.youtube.com/watch?v=${e.id}` : ''),
        duration: e.duration || 0,
        viewCount: e.view_count || 0,
        uploader: e.uploader || e.channel || 'YouTube',
        thumbnail: e.thumbnail || (Array.isArray(e.thumbnails) && e.thumbnails.length ? e.thumbnails[e.thumbnails.length - 1].url : (e.id ? `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg` : null))
      }));

      return sendJson(res, 200, { query: query.trim(), results: entries });
    } catch (err) {
      return sendJson(res, 422, { error: err.message || 'Gagal mencari video.' });
    }
  }

  // API: Analyze link, @username, or search keyword
  if (req.method === 'POST' && pathname === '/api/analyze') {
    try {
      const body = await readJsonBody(req);
      const { url, cookiesFromBrowser = '', platformHint = 'auto' } = body || {};
      if (!url || typeof url !== 'string' || !url.trim()) {
        return sendJson(res, 400, { error: 'Masukkan URL, @username, atau judul lagu/video.' });
      }

      const normalized = normalizeTargetInput(url, platformHint);
      if (normalized.type === 'invalid') {
        return sendJson(res, 400, { error: 'Input tidak valid.' });
      }

      const cleanUrl = normalized.target;
      const platform = detectPlatform(cleanUrl);
      const isPlaylistUrl = normalized.type === 'search'
        || cleanUrl.includes('/playlist?')
        || (cleanUrl.includes('list=') && !cleanUrl.includes('watch?v='))
        || (platform.id === 'instagram' && !cleanUrl.includes('/p/') && !cleanUrl.includes('/reel/'))
        || (platform.id === 'tiktok' && !cleanUrl.includes('/video/'));

      let info = null;
      let streamReferer = '';
      let effectiveUrl = cleanUrl;
      let sniffedMeta = null;

      try {
        if (!ytdlpPath) throw new Error('YTDLP_UNAVAILABLE');
        info = await fetchMediaInfo(cleanUrl, cookiesFromBrowser, isPlaylistUrl);
      } catch (primaryErr) {
        // Cloud / Universal Fallback (Works on Vercel Serverless & MissAV / HLS sites without yt-dlp)
        const cloudResult = await fetchCloudFallbackInfo(cleanUrl, url.trim(), normalized.type);
        if (cloudResult && cloudResult.info) {
          info = cloudResult.info;
          effectiveUrl = cloudResult.effectiveUrl || cleanUrl;
          streamReferer = cloudResult.referer || '';
          sniffedMeta = cloudResult.sniffedMeta || null;
        } else {
          throw new Error(
            !ytdlpPath
              ? 'Server Vercel sedang dalam mode Cloud ringan (tanpa binary yt-dlp). Link ini tidak dapat diekstrak langsung di Vercel; gunakan Railway/Render (Docker) atau jalankan lokal.'
              : primaryErr.message
          );
        }
      }

      if (info._type === 'playlist' && Array.isArray(info.entries)) {
        const entries = info.entries.slice(0, 40).map((e, idx) => {
          const itemUrl = e.url || e.webpage_url || (e.id && platform.id === 'youtube' ? `https://www.youtube.com/watch?v=${e.id}` : cleanUrl);
          const itemThumb = e.thumbnail
            || (Array.isArray(e.thumbnails) && e.thumbnails.length ? e.thumbnails[e.thumbnails.length - 1].url : null)
            || (e.id && platform.id === 'youtube' ? `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg` : info.thumbnail || null);

          return {
            id: e.id || `item-${idx}`,
            title: e.title || `Media Item #${idx + 1}`,
            url: itemUrl,
            duration: e.duration || 0,
            viewCount: e.view_count || 0,
            thumbnail: itemThumb,
            uploader: e.uploader || e.channel || info.uploader || info.channel || ''
          };
        });

        return sendJson(res, 200, {
          type: normalized.type === 'search' ? 'search' : 'playlist',
          platform,
          id: info.id,
          title: normalized.type === 'search' ? `Hasil Pencarian: "${url.trim()}"` : (info.title || 'Koleksi Media / Story / Playlist'),
          uploader: info.uploader || info.channel || '',
          entryCount: info.entries.length,
          entries,
          originalUrl: cleanUrl
        });
      }

      const capabilities = buildFormatCapabilities(info);

      let thumbnail = info.thumbnail;
      const allThumbnails = [];
      if (Array.isArray(info.thumbnails) && info.thumbnails.length > 0) {
        const sortedThumbs = [...info.thumbnails].filter(t => t.url).sort((a, b) => (b.width || 0) - (a.width || 0));
        if (sortedThumbs.length > 0) thumbnail = sortedThumbs[0].url;
        for (const t of sortedThumbs.slice(0, 4)) {
          allThumbnails.push({
            url: t.url,
            width: t.width || 0,
            height: t.height || 0,
            label: t.width ? `${t.width}×${t.height}` : 'HD Cover'
          });
        }
      }

      return sendJson(res, 200, {
        type: 'single',
        platform,
        id: info.id,
        title: info.title || 'Untitled Media',
        uploader: info.uploader || info.channel || info.uploader_id || 'Unknown Creator',
        duration: info.duration || 0,
        viewCount: info.view_count || 0,
        likeCount: info.like_count || 0,
        description: (info.description || '').slice(0, 500),
        thumbnail,
        thumbnails: allThumbnails,
        originalUrl: effectiveUrl,
        referer: streamReferer || cleanUrl,
        detectedStreams: sniffedMeta ? sniffedMeta.allStreams : [],
        webpageUrl: info.webpage_url || cleanUrl,
        videoResolutions: capabilities.videoResolutions,
        audioPresets: capabilities.audioPresets,
        subtitles: capabilities.subtitles,
        chapters: Array.isArray(info.chapters) ? info.chapters : []
      });
    } catch (err) {
      return sendJson(res, 422, { error: err.message || 'Gagal menganalisis link.' });
    }
  }

  // API: Start Download / Conversion Job
  if (req.method === 'POST' && pathname === '/api/download') {
    try {
      const body = await readJsonBody(req);
      const {
        url,
        mode = 'video',
        resolution = 'max',
        container = 'mp4',
        audioPreset = 'wav-16bit',
        trimStart = '',
        trimEnd = '',
        normalizeAudio = false,
        embedMetadata = true,
        audioFx = 'none',          // 'none' | 'bassboost' | 'nightcore' | 'slowed' | '8d' | 'karaoke'
        sampleRate = '',           // '', '44100', '48000', '96000'
        subtitleLang = '',         // '', 'id', 'en', etc.
        cookiesFromBrowser = '',   // '', 'chrome', 'safari', 'firefox', 'brave', 'edge'
        referer = '',
        title = 'media',
        badgeLabel = ''
      } = body || {};

      if (!url) {
        return sendJson(res, 400, { error: 'URL wajib diisi.' });
      }

      // Serverless / Cloud mode without yt-dlp: resolve direct download URL via Cloud API / Sniffer
      if (!ytdlpPath) {
        try {
          let directDownloadUrl = null;
          let filename = `${title || 'imba-media'}.${mode === 'audio' ? (audioPreset.startsWith('wav') ? 'wav' : 'mp3') : container}`;

          // 1. Direct stream URL already sniffed (.mp4 / .m3u8)
          if (/\.(mp4|webm|m3u8|mp3|wav|m4a)(\?|$)/i.test(url)) {
            directDownloadUrl = url;
          }

          // 2. Try Cobalt cloud converter API
          if (!directDownloadUrl) {
            const cobaltPayload = {
              url: url.trim(),
              downloadMode: mode === 'audio' ? 'audio' : 'auto',
              audioFormat: mode === 'audio' ? (audioPreset.startsWith('wav') ? 'wav' : audioPreset === 'opus' ? 'opus' : 'mp3') : 'mp3',
              videoQuality: resolution === 'max' ? 'max' : String(resolution)
            };
            const cRes = await fetch('https://api.cobalt.tools/', {
              method: 'POST',
              headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
              body: JSON.stringify(cobaltPayload)
            });
            if (cRes.ok) {
              const cData = await cRes.json();
              directDownloadUrl = cData.url || cData.picker?.[0]?.url || null;
              if (cData.filename) filename = cData.filename;
            }
          }

          // 3. Fallback to YouTube direct stream URL if available
          if (!directDownloadUrl) {
            const ytCloud = await fetchYouTubeCloudInfo(url.trim());
            const playable = (ytCloud?.formats || []).find(f => f.url && (mode === 'audio' ? f.vcodec === 'none' : f.vcodec !== 'none' && f.acodec !== 'none'));
            if (playable?.url) directDownloadUrl = playable.url;
          }

          // 4. Fallback to universal page sniffer (MissAV, etc.)
          if (!directDownloadUrl) {
            const sniffed = await universalPageSniff(url.trim());
            if (sniffed?.primaryStream) directDownloadUrl = sniffed.primaryStream;
          }

          if (directDownloadUrl) {
            return sendJson(res, 200, {
              directUrl: directDownloadUrl,
              fileName: filename,
              status: 'direct'
            });
          }

          return sendJson(res, 422, {
            error: 'Server Vercel tidak memiliki binary yt-dlp/FFmpeg untuk memproses stream terenkripsi ini. Deploy Dockerfile ke Railway/Render atau gunakan di lokal untuk full 8K/WAV.'
          });
        } catch (cloudErr) {
          return sendJson(res, 500, { error: cloudErr.message });
        }
      }

      // If user clicked Instant 1-Click on a universal site like MissAV, auto-sniff stream if needed
      let targetDownloadUrl = url.trim();
      let effectiveReferer = referer || '';
      if (targetDownloadUrl.toLowerCase().includes('missav') && !targetDownloadUrl.includes('.m3u8')) {
        const sniffed = await universalPageSniff(targetDownloadUrl);
        if (sniffed && sniffed.primaryStream) {
          targetDownloadUrl = sniffed.primaryStream;
          effectiveReferer = sniffed.referer;
        }
      }

      const jobId = crypto.randomBytes(8).toString('hex');
      const safeTitle = (title || 'imba-download')
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 95) || 'imba-media';

      const jobDir = path.join(DOWNLOAD_DIR, jobId);
      fs.mkdirSync(jobDir, { recursive: true });

      const args = [
        '--newline',
        '--no-warnings',
        '--no-check-certificates',
        '--no-playlist',
        '--concurrent-fragments', '8',
        '--user-agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
      ];

      if (effectiveReferer) {
        args.push('--referer', effectiveReferer);
      }

      if (ffmpegPath) {
        args.push('--ffmpeg-location', ffmpegPath);
      }

      if (cookiesFromBrowser && cookiesFromBrowser !== 'none') {
        args.push('--cookies-from-browser', cookiesFromBrowser);
      }

      let targetExt = container;
      const postProcessorArgs = [];
      const audioFilters = [];

      if (mode === 'audio') {
        args.push('-f', 'bestaudio/best');

        if (ffmpegPath) {
          args.push('-x');
          let audioFormat = 'wav';
          let audioQuality = '0';

          if (audioPreset === 'wav-32bit') {
            audioFormat = 'wav';
            targetExt = 'wav';
            postProcessorArgs.push('-acodec', 'pcm_f32le', '-ar', sampleRate || '96000');
          } else if (audioPreset === 'wav-24bit') {
            audioFormat = 'wav';
            targetExt = 'wav';
            postProcessorArgs.push('-acodec', 'pcm_s24le', '-ar', sampleRate || '48000');
          } else if (audioPreset === 'wav-16bit') {
            audioFormat = 'wav';
            targetExt = 'wav';
            postProcessorArgs.push('-acodec', 'pcm_s16le', '-ar', sampleRate || '44100');
          } else if (audioPreset === 'flac') {
            audioFormat = 'flac';
            targetExt = 'flac';
            if (sampleRate) postProcessorArgs.push('-ar', sampleRate);
          } else if (audioPreset === 'alac') {
            audioFormat = 'alac';
            targetExt = 'm4a';
            if (sampleRate) postProcessorArgs.push('-ar', sampleRate);
          } else if (audioPreset.startsWith('mp3-')) {
            audioFormat = 'mp3';
            targetExt = 'mp3';
            const br = audioPreset.split('-')[1] || '320';
            audioQuality = `${br}K`;
            if (sampleRate) postProcessorArgs.push('-ar', sampleRate);
          } else if (audioPreset === 'm4a') {
            audioFormat = 'm4a';
            targetExt = 'm4a';
            audioQuality = '256K';
          } else if (audioPreset === 'opus') {
            audioFormat = 'opus';
            targetExt = 'opus';
          }

          args.push('--audio-format', audioFormat);
          args.push('--audio-quality', audioQuality);

          // Embed metadata & thumbnail for formats that support ID3/tags (MP3, FLAC, M4A, Opus)
          if (embedMetadata && ['mp3', 'flac', 'm4a', 'opus', 'alac'].includes(audioFormat)) {
            args.push('--embed-metadata');
            if (['mp3', 'flac', 'm4a'].includes(audioFormat)) {
              args.push('--embed-thumbnail');
            }
          }
        }
      } else if (mode === 'subtitle') {
        // Subtitle-only download mode
        args.push('--skip-download');
        args.push('--write-subs', '--write-auto-subs');
        args.push('--sub-langs', subtitleLang || 'id,en.*');
        args.push('--sub-format', 'srt/vtt/best');
        targetExt = 'srt';
      } else {
        targetExt = ['mp4', 'mkv', 'webm'].includes(container) ? container : 'mp4';

        let formatSelector = '';
        if (ffmpegPath) {
          if (resolution === 'max' || !resolution) {
            if (targetExt === 'mp4') {
              formatSelector = 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best[ext=mp4]/best';
            } else {
              formatSelector = 'bestvideo+bestaudio/best';
            }
          } else {
            const h = parseInt(resolution, 10) || 1080;
            if (targetExt === 'mp4') {
              formatSelector = `bestvideo[height<=${h}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${h}]+bestaudio/best[height<=${h}]/best`;
            } else {
              formatSelector = `bestvideo[height<=${h}]+bestaudio/best[height<=${h}]/best`;
            }
          }
          args.push('-f', formatSelector);
          args.push('--merge-output-format', targetExt);

          if (embedMetadata) {
            args.push('--embed-metadata');
          }
          if (subtitleLang) {
            args.push('--write-subs', '--write-auto-subs', '--sub-langs', subtitleLang, '--embed-subs');
          }
        } else {
          if (resolution === 'max' || !resolution) {
            formatSelector = 'best[ext=mp4]/best';
          } else {
            const h = parseInt(resolution, 10) || 1080;
            formatSelector = `best[height<=${h}][ext=mp4]/best[height<=${h}]/best`;
          }
          args.push('-f', formatSelector);
        }
      }

      // Studio DSP Audio Effects
      if (ffmpegPath) {
        if (audioFx === 'bassboost') {
          audioFilters.push('equalizer=f=60:width_type=h:width=50:g=8');
        } else if (audioFx === 'nightcore') {
          audioFilters.push('asetrate=48000*1.22,aresample=48000');
        } else if (audioFx === 'slowed') {
          audioFilters.push('asetrate=48000*0.86,aresample=48000,aecho=0.8:0.88:60:0.35');
        } else if (audioFx === '8d') {
          audioFilters.push('apulsator=hz=0.125');
        } else if (audioFx === 'karaoke') {
          audioFilters.push('stereotools=mlev=0.015625');
        }

        if (normalizeAudio) {
          audioFilters.push('loudnorm=I=-16:TP=-1.5:LRA=11');
        }

        if (audioFilters.length > 0) {
          postProcessorArgs.push('-af', audioFilters.join(','));
        }
      }

      if (trimStart && trimEnd && ffmpegPath) {
        args.push('--download-sections', `*${trimStart}-${trimEnd}`);
      } else if (trimStart && !trimEnd && ffmpegPath) {
        args.push('--download-sections', `*${trimStart}-inf`);
      } else if (!trimStart && trimEnd && ffmpegPath) {
        args.push('--download-sections', `*0:00-${trimEnd}`);
      }

      if (postProcessorArgs.length > 0 && ffmpegPath) {
        args.push('--postprocessor-args', `ffmpeg:${postProcessorArgs.join(' ')}`);
      }

      const outputTemplate = path.join(jobDir, `${safeTitle}.%(ext)s`);
      args.push('-o', outputTemplate);
      args.push(targetDownloadUrl);

      const job = {
        id: jobId,
        url,
        title: safeTitle,
        mode,
        resolution,
        audioPreset,
        container: targetExt,
        badgeLabel: badgeLabel || (mode === 'audio' ? audioPreset.toUpperCase() : `VIDEO ${resolution.toUpperCase()}`),
        status: 'downloading',
        progress: 0,
        speed: '',
        eta: '',
        totalSize: '',
        filePath: null,
        fileName: null,
        fileSize: 0,
        error: null,
        createdAt: Date.now(),
        listeners: new Set()
      };

      jobs.set(jobId, job);

      const notifyListeners = () => {
        const payload = JSON.stringify({
          id: job.id,
          title: job.title,
          mode: job.mode,
          badgeLabel: job.badgeLabel,
          status: job.status,
          progress: job.progress,
          speed: job.speed,
          eta: job.eta,
          totalSize: job.totalSize,
          fileName: job.fileName,
          fileSize: job.fileSize,
          fileSizeFormatted: formatBytes(job.fileSize),
          error: job.error
        });
        for (const resStream of job.listeners) {
          try {
            resStream.write(`data: ${payload}\n\n`);
          } catch (_) {}
        }
      };

      const proc = spawn(ytdlpPath, args, {
        env: {
          ...process.env,
          PATH: `${process.env.PATH}:/usr/local/bin:/opt/homebrew/bin:${path.join(process.env.HOME || '', '.local/bin')}`
        }
      });

      let stderrLog = '';

      const parseProgressLine = (line) => {
        if (line.includes('[download]')) {
          const pctMatch = line.match(/(\d+(?:\.\d+)?)%/);
          if (pctMatch) {
            job.progress = Math.min(99, parseFloat(pctMatch[1]));
          }
          const sizeMatch = line.match(/of\s+([~0-9.]+[A-Za-z]+)/);
          if (sizeMatch) job.totalSize = sizeMatch[1];

          const speedMatch = line.match(/at\s+([0-9.]+[A-Za-z/]+)/);
          if (speedMatch) job.speed = speedMatch[1];

          const etaMatch = line.match(/ETA\s+([0-9:]+)/);
          if (etaMatch) job.eta = etaMatch[1];

          notifyListeners();
        } else if (
          line.includes('[ExtractAudio]') ||
          line.includes('[Merger]') ||
          line.includes('[VideoConvertor]') ||
          line.includes('[Metadata]') ||
          line.includes('[EmbedThumbnail]') ||
          line.includes('Post-process')
        ) {
          job.status = 'processing';
          job.progress = 99;
          job.speed = 'Mastering FFmpeg...';
          job.eta = 'Sebentar lagi';
          notifyListeners();
        }
      };

      proc.stdout.on('data', (chunk) => {
        const lines = chunk.toString().split(/\r?\n/);
        for (const l of lines) {
          if (l.trim()) parseProgressLine(l);
        }
      });

      proc.stderr.on('data', (chunk) => {
        stderrLog += chunk.toString();
      });

      proc.on('close', (code) => {
        try {
          const files = fs.existsSync(jobDir) ? fs.readdirSync(jobDir) : [];
          // Pick primary output file (not temporary .part / .ytdl / .webp cover)
          const mediaFile = files.find(f => !f.endsWith('.part') && !f.endsWith('.ytdl') && !f.endsWith('.webp')) || files[0];

          if (code === 0 && mediaFile) {
            const fullPath = path.join(jobDir, mediaFile);
            const stat = fs.statSync(fullPath);
            job.status = 'completed';
            job.progress = 100;
            job.filePath = fullPath;
            job.fileName = mediaFile;
            job.fileSize = stat.size;
            job.speed = 'Selesai';
            job.eta = '00:00';

            // Save to persistent history
            downloadHistory.unshift({
              id: job.id,
              title: job.title,
              url: job.url,
              mode: job.mode,
              badgeLabel: job.badgeLabel,
              fileName: job.fileName,
              filePath: job.filePath,
              fileSize: job.fileSize,
              createdAt: job.createdAt
            });
            saveHistory();
          } else {
            job.status = 'error';
            job.error = stderrLog.trim().split('\n').pop() || 'Gagal mengunduh atau mengonversi media.';
          }
        } catch (err) {
          job.status = 'error';
          job.error = err.message;
        }
        notifyListeners();
        for (const resStream of job.listeners) {
          try { resStream.end(); } catch (_) {}
        }
        job.listeners.clear();
      });

      return sendJson(res, 200, { jobId, status: job.status });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // API: SSE Job Progress Events
  const eventsMatch = pathname.match(/^\/api\/jobs\/([a-f0-9]+)\/events$/);
  if (req.method === 'GET' && eventsMatch) {
    const job = jobs.get(eventsMatch[1]);
    if (!job) {
      return sendJson(res, 404, { error: 'Job tidak ditemukan.' });
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });

    const initialPayload = JSON.stringify({
      id: job.id,
      title: job.title,
      mode: job.mode,
      badgeLabel: job.badgeLabel,
      status: job.status,
      progress: job.progress,
      speed: job.speed,
      eta: job.eta,
      totalSize: job.totalSize,
      fileName: job.fileName,
      fileSize: job.fileSize,
      fileSizeFormatted: formatBytes(job.fileSize),
      error: job.error
    });
    res.write(`data: ${initialPayload}\n\n`);

    if (job.status === 'completed' || job.status === 'error') {
      return res.end();
    }

    job.listeners.add(res);
    req.on('close', () => {
      job.listeners.delete(res);
    });
    return;
  }

  // API: Download or Stream final file (supports Range requests for in-browser audio/video player)
  const fileMatch = pathname.match(/^\/api\/jobs\/([a-f0-9]+)\/file$/);
  if (req.method === 'GET' && fileMatch) {
    const job = jobs.get(fileMatch[1]);
    if (!job || job.status !== 'completed' || !job.filePath || !fs.existsSync(job.filePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('File belum siap atau sudah dihapus.');
    }

    const stat = fs.statSync(job.filePath);
    const ext = path.extname(job.fileName).toLowerCase();
    const isPreview = parsedUrl.query.preview === '1';
    const contentType = isPreview ? (MIME_TYPES[ext] || 'application/octet-stream') : 'application/octet-stream';
    const encodedName = encodeURIComponent(job.fileName).replace(/['()]/g, escape);

    const range = req.headers.range;
    if (range && isPreview) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
      const chunksize = (end - start) + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunksize,
        'Content-Type': contentType
      });
      fs.createReadStream(job.filePath, { start, end }).pipe(res);
      return;
    }

    const headers = {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes'
    };

    if (!isPreview) {
      headers['Content-Disposition'] = `attachment; filename="${job.fileName.replace(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${encodedName}`;
    }

    res.writeHead(200, headers);
    fs.createReadStream(job.filePath).pipe(res);
    return;
  }

  // Serve Static Frontend Files from ./public
  let safePath = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
  if (safePath === '/' || safePath === '') safePath = '/index.html';
  const filePath = path.join(PUBLIC_DIR, safePath);

  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType });
    fs.createReadStream(filePath).pipe(res);
  } else {
    const indexFile = path.join(PUBLIC_DIR, 'index.html');
    if (fs.existsSync(indexFile)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(indexFile).pipe(res);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    }
  }
};

if (require.main === module) {
  const server = http.createServer(handleRequest);
  server.listen(PORT, () => {
    console.log(`\n======================================================`);
    console.log(`🚀 IMBA DOWNLOADER STUDIO PRO v2.0 RUNNING`);
    console.log(`🌐 Local URL : http://localhost:${PORT}`);
    console.log(`🔧 yt-dlp    : ${ytdlpPath}`);
    console.log(`🎵 FFmpeg    : ${ffmpegPath || 'System / Direct Stream'}`);
    console.log(`======================================================\n`);
  });
}

module.exports = { handleRequest };
