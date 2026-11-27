// IMBA Downloader Studio Pro v2.0 Frontend Controller
const state = {
  currentMedia: null,
  activeTab: 'video',
  quickMode: 'all',
  jobs: new Map(),
  history: []
};

// DOM Elements
const urlInput = document.getElementById('urlInput');
const platformHintSelect = document.getElementById('platformHintSelect');
const cookieBrowserSelect = document.getElementById('cookieBrowserSelect');
const pasteBtn = document.getElementById('pasteBtn');
const clearBtn = document.getElementById('clearBtn');
const analyzeBtn = document.getElementById('analyzeBtn');
const analyzeBtnText = document.getElementById('analyzeBtnText');
const tryDemoBtn = document.getElementById('tryDemoBtn');
const statusAlert = document.getElementById('statusAlert');
const inspectorSection = document.getElementById('inspectorSection');
const playlistSection = document.getElementById('playlistSection');
const singleInputBox = document.getElementById('singleInputBox');
const batchInputBox = document.getElementById('batchInputBox');
const imbaconvBox = document.getElementById('imbaconvBox');
const imbaconvUrlInput = document.getElementById('imbaconvUrlInput');
const imbaconvPasteBtn = document.getElementById('imbaconvPasteBtn');
const imbaconvAnalyzeBtn = document.getElementById('imbaconvAnalyzeBtn');
const batchTextarea = document.getElementById('batchTextarea');
const batchCountLabel = document.getElementById('batchCountLabel');
const startBatchBtn = document.getElementById('startBatchBtn');
const batchPresetSelect = document.getElementById('batchPresetSelect');
const jobsList = document.getElementById('jobsList');
const historyList = document.getElementById('historyList');
const emptyQueueState = document.getElementById('emptyQueueState');
const queueCounter = document.getElementById('queueCounter');
const historyCounter = document.getElementById('historyCounter');
const clearCompletedBtn = document.getElementById('clearCompletedBtn');
const clearHistoryBtn = document.getElementById('clearHistoryBtn');
const videoContainerSelect = document.getElementById('videoContainerSelect');
const videoSubtitleSelect = document.getElementById('videoSubtitleSelect');
const trimStartInput = document.getElementById('trimStart');
const trimEndInput = document.getElementById('trimEnd');
const audioFxSelect = document.getElementById('audioFxSelect');
const sampleRateSelect = document.getElementById('sampleRateSelect');
const normalizeAudioInput = document.getElementById('normalizeAudio');
const embedMetadataInput = document.getElementById('embedMetadata');
const mediaPlayerModal = document.getElementById('mediaPlayerModal');
const playerStage = document.getElementById('playerStage');
const playerTitle = document.getElementById('playerTitle');
const playerBadge = document.getElementById('playerBadge');
const closePlayerBtn = document.getElementById('closePlayerBtn');

// Format helper: seconds -> MM:SS or HH:MM:SS
function formatDuration(sec) {
  if (!sec || isNaN(sec)) return 'LIVE / STORY';
  const total = Math.round(Number(sec));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatNumber(num) {
  if (!num) return '0';
  return Number(num).toLocaleString('id-ID');
}

function showAlert(message, type = 'loading') {
  statusAlert.textContent = message;
  statusAlert.className = `alert-bar ${type}`;
  statusAlert.classList.remove('hidden');
}

function hideAlert() {
  statusAlert.classList.add('hidden');
}

// Check Backend Engine Status & Load History
async function checkStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    const statusEl = document.getElementById('engineStatus');
    if (data.ok) {
      statusEl.innerHTML = `<span class="status-dot online"></span><span class="status-label">yt-dlp + ${data.hasFfmpeg ? 'FFmpeg Pro' : 'Direct Stream'}</span>`;
    }
  } catch (_) {}
  loadHistory();
}

async function loadHistory() {
  try {
    const res = await fetch('/api/history');
    const data = await res.json();
    state.history = Array.isArray(data.items) ? data.items : [];
    renderHistoryList();
  } catch (_) {}
}

function renderHistoryList() {
  historyCounter.textContent = String(state.history.length);
  if (state.history.length === 0) {
    historyList.innerHTML = `
      <div class="empty-queue">
        <p>Belum ada riwayat unduhan yang tersimpan.</p>
      </div>
    `;
    return;
  }

  historyList.innerHTML = '';
  state.history.forEach((item) => {
    const card = document.createElement('div');
    card.className = 'job-card';
    const isAudio = item.mode === 'audio';
    const fileUrl = `/api/jobs/${item.id}/file`;
    const dateStr = new Date(item.createdAt || Date.now()).toLocaleString('id-ID');

    card.innerHTML = `
      <div class="job-top">
        <div class="job-info">
          <span class="job-type-badge ${isAudio ? 'audio' : ''}">${item.badgeLabel || item.mode?.toUpperCase()}</span>
          <span class="job-title" title="${item.title}">${item.title}</span>
        </div>
        <div class="job-actions">
          ${item.exists ? `
            <button type="button" class="btn-play-file" data-play-job="${item.id}" data-play-mode="${item.mode}" data-play-title="${item.title}">
              ▶ Putar Preview
            </button>
            <a href="${fileUrl}" class="btn-save-file" download>
              ⬇ Simpan (${item.fileSizeFormatted || 'File'})
            </a>
          ` : `<span class="mono-meta">File lokal sudah dibersihkan</span>`}
          <button type="button" class="btn-icon" data-reanalyze="${item.url}">↻ Unduh Ulang</button>
        </div>
      </div>
      <div class="job-meta-row">
        <span>${item.fileName || item.title}</span>
        <span>${dateStr}</span>
      </div>
    `;
    historyList.appendChild(card);
  });

  historyList.querySelectorAll('[data-play-job]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openMediaPlayer(btn.dataset.playJob, btn.dataset.playTitle, btn.dataset.playMode);
    });
  });

  historyList.querySelectorAll('[data-reanalyze]').forEach((btn) => {
    btn.addEventListener('click', () => {
      urlInput.value = btn.dataset.reanalyze;
      clearBtn.classList.remove('hidden');
      analyzeUrl(urlInput.value);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

// Built-in Media Player Modal
function openMediaPlayer(jobId, title, mode) {
  playerTitle.textContent = title || 'Studio Media Preview';
  playerBadge.textContent = mode === 'audio' ? 'STUDIO AUDIO PLAYER' : 'ULTRA HD VIDEO PLAYER';
  const streamUrl = `/api/jobs/${jobId}/file?preview=1`;

  if (mode === 'audio') {
    playerStage.innerHTML = `<audio controls autoplay src="${streamUrl}"></audio>`;
  } else {
    playerStage.innerHTML = `<video controls autoplay playsinline src="${streamUrl}"></video>`;
  }
  mediaPlayerModal.classList.remove('hidden');
}

closePlayerBtn.addEventListener('click', () => {
  playerStage.innerHTML = '';
  mediaPlayerModal.classList.add('hidden');
});

mediaPlayerModal.addEventListener('click', (e) => {
  if (e.target === mediaPlayerModal) {
    playerStage.innerHTML = '';
    mediaPlayerModal.classList.add('hidden');
  }
});

// Queue vs History Tabs
document.querySelectorAll('[data-qtab]').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('[data-qtab]').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    const target = tab.dataset.qtab;
    const isHistory = target === 'history';
    jobsList.classList.toggle('hidden', isHistory);
    historyList.classList.toggle('hidden', !isHistory);
    clearCompletedBtn.classList.toggle('hidden', isHistory);
    clearHistoryBtn.classList.toggle('hidden', !isHistory);
    if (isHistory) loadHistory();
  });
});

clearHistoryBtn.addEventListener('click', async () => {
  await fetch('/api/history', { method: 'DELETE' });
  state.history = [];
  renderHistoryList();
});

// Update Clear button visibility & dynamic button label
urlInput.addEventListener('input', () => {
  const val = urlInput.value.trim();
  clearBtn.classList.toggle('hidden', !val);
  if (val && !/^https?:\/\//i.test(val) && !val.startsWith('@')) {
    analyzeBtnText.textContent = 'Cari Video / Lagu';
  } else if (val.startsWith('@')) {
    analyzeBtnText.textContent = 'Buka Profil / Story';
  } else {
    analyzeBtnText.textContent = 'Analisis & Unduh';
  }
});

// Paste from clipboard
pasteBtn.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      urlInput.value = text.trim();
      clearBtn.classList.remove('hidden');
      analyzeUrl(urlInput.value);
    }
  } catch (_) {
    urlInput.focus();
  }
});

clearBtn.addEventListener('click', () => {
  urlInput.value = '';
  clearBtn.classList.add('hidden');
  inspectorSection.classList.add('hidden');
  playlistSection.classList.add('hidden');
  hideAlert();
  urlInput.focus();
});

// Demo link button
tryDemoBtn.addEventListener('click', () => {
  urlInput.value = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
  clearBtn.classList.remove('hidden');
  analyzeUrl(urlInput.value);
});

// Analyze on Enter or Button Click
analyzeBtn.addEventListener('click', () => analyzeUrl(urlInput.value));
urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    analyzeUrl(urlInput.value);
  }
});

// Navigation Mode Switcher (YouTube Max / YT to WAV / Story Saver / Search / Batch)
document.querySelectorAll('#quickModeNav .nav-tab').forEach((pill) => {
  pill.addEventListener('click', () => {
    document.querySelectorAll('#quickModeNav .nav-tab').forEach(p => p.classList.remove('active'));
    pill.classList.add('active');

    const mode = pill.dataset.quickMode;
    state.quickMode = mode;
    const heroTitle = document.getElementById('heroTitle');
    const heroSubtitle = document.getElementById('heroSubtitle');

    if (mode === 'batch') {
      singleInputBox.classList.add('hidden');
      imbaconvBox.classList.add('hidden');
      batchInputBox.classList.remove('hidden');
      heroTitle.textContent = 'Batch Download';
      heroSubtitle.textContent = 'Multi-Link · 1 Baris per URL';
      return;
    } else if (mode === 'imbaconv') {
      singleInputBox.classList.add('hidden');
      batchInputBox.classList.add('hidden');
      imbaconvBox.classList.remove('hidden');
      heroTitle.textContent = 'IMBAConv';
      heroSubtitle.textContent = 'MissAV · HLS (.m3u8) · Embed · 1000+ Situs';
      imbaconvUrlInput.focus();
      return;
    } else {
      singleInputBox.classList.remove('hidden');
      batchInputBox.classList.add('hidden');
      imbaconvBox.classList.add('hidden');
    }

    platformHintSelect.classList.toggle('hidden', mode !== 'story');

    if (mode === 'wav') {
      heroTitle.textContent = 'YouTube to WAV / MP3';
      heroSubtitle.textContent = 'WAV 32-bit · 24-bit · 16-bit · FLAC · MP3 320k';
      urlInput.placeholder = 'Tempel link YouTube atau ketik judul lagu...';
      switchStudioTab('audio');
    } else if (mode === 'story') {
      heroTitle.textContent = 'Story Saver';
      heroSubtitle.textContent = 'Instagram Story · Reels · TikTok · @username';
      platformHintSelect.value = 'instagram';
      urlInput.placeholder = 'Ketik @username atau tempel link Story / Reels...';
      switchStudioTab('video');
    } else if (mode === 'search') {
      heroTitle.textContent = 'Cari Video & Lagu';
      heroSubtitle.textContent = 'Ketik judul lalu tekan Enter';
      urlInput.placeholder = 'Cari judul lagu atau video...';
      urlInput.focus();
    } else {
      heroTitle.textContent = 'IMBA Downloader';
      heroSubtitle.textContent = '4K/8K Video · WAV · MP3 · Story · Universal';
      urlInput.placeholder = 'Tempel link atau ketik judul...';
    }
  });
});

// Instant 1-Click Mode Chips
document.querySelectorAll('[data-instant]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    let targetUrl = urlInput.value.trim();
    if (!targetUrl) {
      try {
        const clip = await navigator.clipboard.readText();
        if (clip && clip.startsWith('http')) {
          targetUrl = clip.trim();
          urlInput.value = targetUrl;
          clearBtn.classList.remove('hidden');
        }
      } catch (_) {}
    }

    if (!targetUrl) {
      showAlert('Tempel link video/audio terlebih dahulu di kolom input di atas.', 'error');
      urlInput.focus();
      return;
    }

    hideAlert();
    const action = btn.dataset.instant;
    const titleLabel = state.currentMedia && state.currentMedia.originalUrl === targetUrl
      ? state.currentMedia.title
      : 'Instant Media Download';

    const commonOpts = {
      url: targetUrl,
      title: titleLabel,
      cookiesFromBrowser: cookieBrowserSelect.value,
      trimStart: trimStartInput.value.trim(),
      trimEnd: trimEndInput.value.trim(),
      audioFx: audioFxSelect.value,
      sampleRate: sampleRateSelect.value,
      normalizeAudio: normalizeAudioInput.checked,
      embedMetadata: embedMetadataInput.checked
    };

    if (action === 'video-max') {
      startDownloadJob({ ...commonOpts, mode: 'video', resolution: 'max', container: 'mp4', badgeLabel: 'VIDEO MAX 4K/8K' });
    } else if (action === 'wav-32bit') {
      startDownloadJob({ ...commonOpts, mode: 'audio', audioPreset: 'wav-32bit', container: 'wav', badgeLabel: 'WAV 32-BIT FLOAT' });
    } else if (action === 'wav-24bit') {
      startDownloadJob({ ...commonOpts, mode: 'audio', audioPreset: 'wav-24bit', container: 'wav', badgeLabel: 'WAV 24-BIT STUDIO' });
    } else if (action === 'wav-16bit') {
      startDownloadJob({ ...commonOpts, mode: 'audio', audioPreset: 'wav-16bit', container: 'wav', badgeLabel: 'WAV 16-BIT CD' });
    } else if (action === 'mp3-320') {
      startDownloadJob({ ...commonOpts, mode: 'audio', audioPreset: 'mp3-320', container: 'mp3', badgeLabel: 'MP3 320KBPS' });
    }
  });
});

// Studio Tabs (Video vs Audio vs Chapters)
document.querySelectorAll('.panel-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    switchStudioTab(tab.dataset.tab);
  });
});

function switchStudioTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll('.panel-tab').forEach(t => {
    t.classList.toggle('active', t.dataset.tab === tabName);
  });
  document.getElementById('videoTabPane').classList.toggle('hidden', tabName !== 'video');
  document.getElementById('audioTabPane').classList.toggle('hidden', tabName !== 'audio');
  document.getElementById('chaptersTabPane').classList.toggle('hidden', tabName !== 'chapters');
}

// Analyze URL, @username, or Search Query via Backend
async function analyzeUrl(rawInput) {
  const input = (rawInput || '').trim();
  if (!input) {
    showAlert('Masukkan link video/story, @username, atau kata kunci pencarian.', 'error');
    return;
  }

  analyzeBtn.disabled = true;
  const isSearch = !/^https?:\/\//i.test(input) && !input.startsWith('@');
  showAlert(
    isSearch
      ? `🔎 Mencari "${input}" di database YouTube...`
      : '🔍 Menganalisis stream resolusi tertinggi, trek audio studio & bab video...',
    'loading'
  );

  try {
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: input,
        cookiesFromBrowser: cookieBrowserSelect.value,
        platformHint: platformHintSelect.classList.contains('hidden') ? 'auto' : platformHintSelect.value
      })
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Gagal menganalisis input.');
    }

    hideAlert();
    state.currentMedia = data;

    if (data.type === 'playlist' || data.type === 'search') {
      renderPlaylistInspector(data);
    } else {
      renderSingleInspector(data);
    }
  } catch (err) {
    showAlert(`⚠️ ${err.message}`, 'error');
  } finally {
    analyzeBtn.disabled = false;
  }
}

// Render Single Video/Audio Inspector
function renderSingleInspector(data) {
  playlistSection.classList.add('hidden');
  inspectorSection.classList.remove('hidden');

  const thumbUrl = data.thumbnail || 'https://via.placeholder.com/640x360/10121b/8b5cf6?text=IMBA+MEDIA';
  document.getElementById('mediaThumbnail').src = thumbUrl;
  document.getElementById('downloadThumbBtn').href = thumbUrl;
  document.getElementById('mediaDuration').textContent = formatDuration(data.duration);
  document.getElementById('mediaPlatformPill').textContent = data.platform?.name || 'Media';
  document.getElementById('mediaTitle').textContent = data.title;
  document.getElementById('mediaUploader').textContent = data.uploader || 'Creator';
  document.getElementById('mediaViews').textContent = data.viewCount ? `${formatNumber(data.viewCount)} tayangan` : 'Kualitas Asli';

  trimStartInput.value = '';
  trimEndInput.value = '';

  // Chapters count badge
  const chapters = Array.isArray(data.chapters) ? data.chapters : [];
  document.getElementById('chaptersTabSub').textContent = chapters.length > 0 ? `(${chapters.length})` : '';

  // Render Video Resolutions (Ultra-Minimalist Compact Cards)
  const videoGrid = document.getElementById('videoResolutionsGrid');
  videoGrid.innerHTML = '';

  const maxHeight = data.videoResolutions?.[0]?.height;
  const maxShort = maxHeight >= 4320 ? '8K' : maxHeight >= 2160 ? '4K' : maxHeight >= 1440 ? '2K' : maxHeight ? `${maxHeight}p` : 'MAX';
  const maxSize = data.videoResolutions?.[0]?.sizeFormatted || 'Best';

  const dlSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 3v12"/><path d="m8 11 4 4 4-4"/><path d="M5 19h14"/></svg>`;

  const maxCard = document.createElement('button');
  maxCard.type = 'button';
  maxCard.className = 'compact-card featured';
  maxCard.dataset.dlVideo = 'max';
  maxCard.dataset.label = `MAX ${maxShort}`;
  maxCard.innerHTML = `
    <div class="compact-row">
      <span class="compact-title">MAX ${maxShort}</span>
      <span class="format-badge badge-emerald">BEST</span>
    </div>
    <div class="compact-row">
      <span class="compact-meta">${maxSize}</span>
      <span class="compact-dl-icon">${dlSvg}</span>
    </div>
  `;
  videoGrid.appendChild(maxCard);

  const resolutions = data.videoResolutions && data.videoResolutions.length
    ? data.videoResolutions
    : [
        { height: 2160, fps: 60, sizeFormatted: 'Auto' },
        { height: 1440, fps: 60, sizeFormatted: 'Auto' },
        { height: 1080, fps: 60, sizeFormatted: 'Auto' },
        { height: 720, fps: 30, sizeFormatted: 'Auto' },
        { height: 480, fps: 30, sizeFormatted: 'Auto' },
        { height: 360, fps: 30, sizeFormatted: 'Auto' }
      ];

  resolutions.forEach((res) => {
    const shortRes = res.height >= 4320 ? '8K' : res.height >= 2160 ? '4K' : res.height >= 1440 ? '2K' : `${res.height}p`;
    const fpsTag = res.fps && res.fps >= 50 ? `${res.fps}fps` : `${res.height}p`;
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'compact-card';
    card.dataset.dlVideo = res.height;
    card.dataset.label = shortRes;
    card.innerHTML = `
      <div class="compact-row">
        <span class="compact-title">${shortRes}</span>
        <span class="format-badge">${fpsTag}</span>
      </div>
      <div class="compact-row">
        <span class="compact-meta">${res.sizeFormatted || 'Auto'}</span>
        <span class="compact-dl-icon">${dlSvg}</span>
      </div>
    `;
    videoGrid.appendChild(card);
  });

  // Render Audio Presets (Ultra-Minimalist Compact Cards)
  const audioGrid = document.getElementById('audioPresetsGrid');
  audioGrid.innerHTML = '';

  const shortAudioTitles = {
    'wav-32bit': { title: 'WAV 32-bit', tag: '96kHz' },
    'wav-24bit': { title: 'WAV 24-bit', tag: '48kHz' },
    'wav-16bit': { title: 'WAV 16-bit', tag: 'CD' },
    'flac': { title: 'FLAC', tag: 'Lossless' },
    'alac': { title: 'ALAC', tag: 'Apple' },
    'mp3-320': { title: 'MP3 320k', tag: 'Max' },
    'mp3-256': { title: 'MP3 256k', tag: 'High' },
    'mp3-192': { title: 'MP3 192k', tag: 'Std' },
    'mp3-128': { title: 'MP3 128k', tag: 'Lite' },
    'm4a': { title: 'M4A AAC', tag: '256k' },
    'opus': { title: 'Opus', tag: '160k' }
  };

  (data.audioPresets || []).forEach((preset, idx) => {
    const info = shortAudioTitles[preset.id] || { title: preset.badge, tag: preset.bitrate };
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `compact-card ${idx < 3 ? 'featured' : ''}`;
    card.dataset.dlAudio = preset.id;
    card.dataset.ext = preset.format;
    card.dataset.label = info.title;
    card.innerHTML = `
      <div class="compact-row">
        <span class="compact-title">${info.title}</span>
        <span class="format-badge ${preset.format === 'wav' ? 'badge-cyan' : ''}">${info.tag}</span>
      </div>
      <div class="compact-row">
        <span class="compact-meta">${preset.estimatedSize || preset.bitrate}</span>
        <span class="compact-dl-icon">${dlSvg}</span>
      </div>
    `;
    audioGrid.appendChild(card);
  });

  // Render Chapters & Subtitles Tab
  const chaptersGrid = document.getElementById('chaptersListGrid');
  chaptersGrid.innerHTML = '';
  if (chapters.length === 0) {
    chaptersGrid.innerHTML = `
      <div class="empty-queue" style="padding: 18px;">
        <p>Video ini tidak memiliki timestamp bab (chapters). Kamu tetap bisa memotong menit/detik manual lewat panel <strong>Studio Cut</strong> di sebelah kiri atau mengunduh file Subtitle (.SRT) di atas.</p>
      </div>
    `;
  } else {
    chapters.forEach((ch, idx) => {
      const startStr = formatDuration(ch.start_time || 0);
      const endStr = formatDuration(ch.end_time || data.duration);
      const row = document.createElement('div');
      row.className = 'chapter-row';
      row.innerHTML = `
        <div class="chapter-info">
          <span class="chapter-time">${startStr} - ${endStr}</span>
          <span class="chapter-title">${idx + 1}. ${ch.title || `Chapter ${idx + 1}`}</span>
        </div>
        <div class="chapter-actions">
          <button type="button" class="btn-download-format" data-ch-start="${startStr}" data-ch-end="${endStr}" data-ch-title="${ch.title || `Chapter ${idx + 1}`}" data-ch-mode="video">🎬 MP4</button>
          <button type="button" class="btn-download-format" data-ch-start="${startStr}" data-ch-end="${endStr}" data-ch-title="${ch.title || `Chapter ${idx + 1}`}" data-ch-mode="wav">🎚️ WAV</button>
          <button type="button" class="btn-download-format" data-ch-start="${startStr}" data-ch-end="${endStr}" data-ch-title="${ch.title || `Chapter ${idx + 1}`}" data-ch-mode="mp3">🎵 MP3</button>
        </div>
      `;
      chaptersGrid.appendChild(row);
    });

    chaptersGrid.querySelectorAll('[data-ch-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.chMode;
        const chTitle = `${data.title} - ${btn.dataset.chTitle}`;
        startDownloadJob({
          url: data.originalUrl,
          title: chTitle,
          mode: m === 'video' ? 'video' : 'audio',
          resolution: 'max',
          audioPreset: m === 'wav' ? 'wav-24bit' : 'mp3-320',
          container: m === 'video' ? 'mp4' : m,
          trimStart: btn.dataset.chStart,
          trimEnd: btn.dataset.chEnd,
          audioFx: audioFxSelect.value,
          sampleRate: sampleRateSelect.value,
          normalizeAudio: normalizeAudioInput.checked,
          embedMetadata: embedMetadataInput.checked,
          cookiesFromBrowser: cookieBrowserSelect.value,
          badgeLabel: `CHAPTER (${m.toUpperCase()})`
        });
      });
    });
  }

  // Bind Subtitle-only download buttons
  document.getElementById('dlSubIdBtn').onclick = () => {
    startDownloadJob({
      url: data.originalUrl,
      title: `${data.title} [Sub-ID]`,
      mode: 'subtitle',
      subtitleLang: 'id',
      cookiesFromBrowser: cookieBrowserSelect.value,
      badgeLabel: 'SUBTITLE ID (.SRT)'
    });
  };
  document.getElementById('dlSubEnBtn').onclick = () => {
    startDownloadJob({
      url: data.originalUrl,
      title: `${data.title} [Sub-EN]`,
      mode: 'subtitle',
      subtitleLang: 'en,en-US',
      cookiesFromBrowser: cookieBrowserSelect.value,
      badgeLabel: 'SUBTITLE EN (.SRT)'
    });
  };

  // Bind Download Video clicks
  videoGrid.querySelectorAll('[data-dl-video]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const resolution = btn.dataset.dlVideo;
      const container = videoContainerSelect.value;
      startDownloadJob({
        url: data.originalUrl,
        referer: data.referer || '',
        title: data.title,
        mode: 'video',
        resolution,
        container,
        subtitleLang: videoSubtitleSelect.value,
        trimStart: trimStartInput.value.trim(),
        trimEnd: trimEndInput.value.trim(),
        audioFx: audioFxSelect.value,
        normalizeAudio: normalizeAudioInput.checked,
        embedMetadata: embedMetadataInput.checked,
        cookiesFromBrowser: cookieBrowserSelect.value,
        badgeLabel: `${btn.dataset.label} ${container.toUpperCase()}`
      });
    });
  });

  // Bind Convert Audio clicks
  audioGrid.querySelectorAll('[data-dl-audio]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const audioPreset = btn.dataset.dlAudio;
      const ext = btn.dataset.ext;
      const fxTag = audioFxSelect.value !== 'none' ? ` + ${audioFxSelect.value.toUpperCase()}` : '';
      startDownloadJob({
        url: data.originalUrl,
        referer: data.referer || '',
        title: data.title,
        mode: 'audio',
        audioPreset,
        container: ext,
        trimStart: trimStartInput.value.trim(),
        trimEnd: trimEndInput.value.trim(),
        audioFx: audioFxSelect.value,
        sampleRate: sampleRateSelect.value,
        normalizeAudio: normalizeAudioInput.checked,
        embedMetadata: embedMetadataInput.checked,
        cookiesFromBrowser: cookieBrowserSelect.value,
        badgeLabel: `${btn.dataset.label}${fxTag}`
      });
    });
  });
}

// Render Search Results / Playlist / Profile Story Collection
function renderPlaylistInspector(data) {
  inspectorSection.classList.add('hidden');
  playlistSection.classList.remove('hidden');

  const isSearch = data.type === 'search';
  document.getElementById('collectionTypeChip').textContent = isSearch
    ? '🔎 Hasil Pencarian Langsung'
    : '📦 Koleksi Multi-Item / Profile / Playlist';
  document.getElementById('playlistTitle').textContent = data.title;
  document.getElementById('playlistMeta').textContent = `${data.entries.length} item ditemukan • Klik gambar untuk inspeksi detail atau langsung unduh di bawah`;

  const grid = document.getElementById('playlistItemsGrid');
  grid.innerHTML = '';

  data.entries.forEach((entry, idx) => {
    const thumb = entry.thumbnail || 'https://via.placeholder.com/480x270/10121b/8b5cf6?text=MEDIA';
    const card = document.createElement('div');
    card.className = 'playlist-card';
    card.innerHTML = `
      <div class="playlist-thumb-wrap" data-inspect-idx="${idx}" title="Klik untuk memilih resolusi lengkap & studio cut">
        <img src="${thumb}" alt="${entry.title}" loading="lazy" />
        <span class="duration-pill">${formatDuration(entry.duration)}</span>
      </div>
      <div class="playlist-card-body">
        <div>
          <div class="mono-meta">#${idx + 1} • ${entry.uploader || 'Media'}</div>
          <div class="playlist-card-title">${entry.title}</div>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;">
          <button type="button" class="btn-download-format" data-entry-idx="${idx}" data-entry-mode="inspect">🔍 Detail</button>
          <button type="button" class="btn-download-format" data-entry-idx="${idx}" data-entry-mode="video">🎬 MP4</button>
          <button type="button" class="btn-download-format" data-entry-idx="${idx}" data-entry-mode="wav">🎚️ WAV</button>
          <button type="button" class="btn-download-format" data-entry-idx="${idx}" data-entry-mode="mp3">🎵 MP3</button>
        </div>
      </div>
    `;
    grid.appendChild(card);
  });

  grid.querySelectorAll('[data-inspect-idx]').forEach((el) => {
    el.addEventListener('click', () => {
      const entry = data.entries[Number(el.dataset.inspectIdx)];
      if (entry && entry.url) {
        urlInput.value = entry.url;
        analyzeUrl(entry.url);
      }
    });
  });

  grid.querySelectorAll('[data-entry-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const entry = data.entries[Number(btn.dataset.entryIdx)];
      const m = btn.dataset.entryMode;
      if (m === 'inspect') {
        urlInput.value = entry.url;
        analyzeUrl(entry.url);
      } else if (m === 'video') {
        startDownloadJob({ url: entry.url, title: entry.title, mode: 'video', resolution: 'max', container: 'mp4', cookiesFromBrowser: cookieBrowserSelect.value, badgeLabel: 'VIDEO MAX' });
      } else if (m === 'wav') {
        startDownloadJob({ url: entry.url, title: entry.title, mode: 'audio', audioPreset: 'wav-24bit', container: 'wav', cookiesFromBrowser: cookieBrowserSelect.value, badgeLabel: 'WAV 24-BIT' });
      } else {
        startDownloadJob({ url: entry.url, title: entry.title, mode: 'audio', audioPreset: 'mp3-320', container: 'mp3', cookiesFromBrowser: cookieBrowserSelect.value, badgeLabel: 'MP3 320K' });
      }
    });
  });

  document.getElementById('downloadAllPlaylistBtn').onclick = () => {
    const [mode, presetOrRes, container] = document.getElementById('playlistPresetSelect').value.split('|');
    data.entries.forEach((entry) => {
      startDownloadJob({
        url: entry.url,
        title: entry.title,
        mode,
        resolution: mode === 'video' ? presetOrRes : 'max',
        audioPreset: mode === 'audio' ? presetOrRes : 'wav-16bit',
        container,
        cookiesFromBrowser: cookieBrowserSelect.value,
        badgeLabel: `${mode.toUpperCase()} (${container.toUpperCase()})`
      });
    });
  };
}

// Start a Download / Conversion Job and stream SSE progress
async function startDownloadJob(options) {
  try {
    const res = await fetch('/api/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options)
    });

    const data = await res.json();
    if (!res.ok) {
      showAlert(`⚠️ ${data.error || 'Gagal memulai proses download'}`, 'error');
      return;
    }

    // Direct Cloud Download mode (Vercel Serverless)
    if (data.directUrl) {
      const a = document.createElement('a');
      a.href = data.directUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.setAttribute('download', data.fileName || '');
      document.body.appendChild(a);
      a.click();
      a.remove();
      showAlert(`✅ Link unduhan siap! Mengunduh ${data.fileName || 'media'}...`, 'loading');
      setTimeout(hideAlert, 4000);
      return;
    }

    const jobId = data.jobId;
    createJobCard(jobId, options);
    subscribeJobEvents(jobId);
  } catch (err) {
    showAlert(`⚠️ ${err.message}`, 'error');
  }
}

function updateQueueCounter() {
  const count = state.jobs.size;
  queueCounter.textContent = String(count);
  emptyQueueState.classList.toggle('hidden', count > 0);
}

function createJobCard(jobId, options) {
  const card = document.createElement('div');
  card.className = 'job-card';
  card.id = `job-${jobId}`;

  const isAudio = options.mode === 'audio';
  card.innerHTML = `
    <div class="job-top">
      <div class="job-info">
        <span class="job-type-badge ${isAudio ? 'audio' : ''}">${options.badgeLabel || (options.container || 'MEDIA').toUpperCase()}</span>
        <span class="job-title" title="${options.title}">${options.title}</span>
      </div>
      <div class="job-actions" id="job-actions-${jobId}">
        <span class="mono-meta" id="job-status-text-${jobId}">Menyiapkan stream...</span>
      </div>
    </div>
    <div class="job-progress-track">
      <div class="job-progress-bar" id="job-bar-${jobId}" style="width: 3%"></div>
    </div>
    <div class="job-meta-row">
      <span id="job-pct-${jobId}">0%</span>
      <span id="job-speed-${jobId}">Menghubungkan ke server media...</span>
    </div>
  `;

  jobsList.prepend(card);
  state.jobs.set(jobId, { id: jobId, status: 'downloading', mode: options.mode, title: options.title, card });
  updateQueueCounter();
}

function subscribeJobEvents(jobId) {
  const evtSource = new EventSource(`/api/jobs/${jobId}/events`);

  evtSource.onmessage = (event) => {
    try {
      const payload = JSON.parse(event.data);
      updateJobCardUI(jobId, payload);
      if (payload.status === 'completed' || payload.status === 'error') {
        evtSource.close();
        loadHistory();
      }
    } catch (_) {}
  };

  evtSource.onerror = () => {
    evtSource.close();
  };
}

function updateJobCardUI(jobId, payload) {
  const bar = document.getElementById(`job-bar-${jobId}`);
  const pct = document.getElementById(`job-pct-${jobId}`);
  const speed = document.getElementById(`job-speed-${jobId}`);
  const statusText = document.getElementById(`job-status-text-${jobId}`);
  const actionsBox = document.getElementById(`job-actions-${jobId}`);

  if (!bar) return;

  const jobEntry = state.jobs.get(jobId);
  if (jobEntry) jobEntry.status = payload.status;

  bar.style.width = `${Math.max(4, payload.progress || 0)}%`;
  pct.textContent = `${(payload.progress || 0).toFixed(1)}% ${payload.totalSize ? `dari ${payload.totalSize}` : ''}`;

  if (payload.status === 'downloading') {
    if (statusText) statusText.textContent = 'Mengunduh...';
    speed.textContent = `${payload.speed ? `Kecepatan: ${payload.speed}` : 'Mengunduh stream...'} ${payload.eta ? `• ETA ${payload.eta}` : ''}`;
  } else if (payload.status === 'processing') {
    if (statusText) statusText.textContent = 'Mastering FFmpeg...';
    speed.textContent = 'Menggabungkan stream kualitas tinggi / menerapkan efek DSP & metadata...';
  } else if (payload.status === 'completed') {
    bar.style.width = '100%';
    bar.classList.add('completed');
    pct.textContent = `100% • ${payload.fileSizeFormatted || 'Selesai'}`;
    speed.textContent = `File siap: ${payload.fileName || ''}`;

    const fileUrl = `/api/jobs/${jobId}/file`;
    const isPlayable = payload.mode !== 'subtitle';

    actionsBox.innerHTML = `
      ${isPlayable ? `
        <button type="button" class="btn-play-file" id="play-btn-${jobId}">
          ▶ Putar Preview
        </button>
      ` : ''}
      <a href="${fileUrl}" class="btn-save-file" download>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        <span>Simpan ke Perangkat</span>
      </a>
    `;

    const playBtn = document.getElementById(`play-btn-${jobId}`);
    if (playBtn) {
      playBtn.addEventListener('click', () => {
        openMediaPlayer(jobId, payload.title || jobEntry?.title, payload.mode || jobEntry?.mode);
      });
    }

    // Trigger automatic browser download save dialog
    const autoLink = document.createElement('a');
    autoLink.href = fileUrl;
    autoLink.setAttribute('download', payload.fileName || '');
    document.body.appendChild(autoLink);
    autoLink.click();
    autoLink.remove();
  } else if (payload.status === 'error') {
    bar.style.width = '100%';
    bar.classList.add('error');
    if (statusText) statusText.textContent = 'Gagal';
    speed.textContent = payload.error || 'Terjadi kesalahan saat mengunduh.';
  }
}

// Clear completed jobs
clearCompletedBtn.addEventListener('click', () => {
  for (const [jobId, job] of state.jobs.entries()) {
    if (job.status === 'completed' || job.status === 'error') {
      job.card.remove();
      state.jobs.delete(jobId);
    }
  }
  updateQueueCounter();
});

// Batch Multi-Link Handling & Drag-and-Drop .txt support
batchTextarea.addEventListener('input', updateBatchCount);
batchTextarea.addEventListener('dragover', (e) => { e.preventDefault(); });
batchTextarea.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    const reader = new FileReader();
    reader.onload = () => {
      batchTextarea.value += (batchTextarea.value ? '\n' : '') + reader.result;
      updateBatchCount();
    };
    reader.readAsText(file);
  }
});

function updateBatchCount() {
  const urls = batchTextarea.value
    .split(/\r?\n/)
    .map(u => u.trim())
    .filter(u => u.startsWith('http://') || u.startsWith('https://'));
  batchCountLabel.textContent = `${urls.length} link valid terdeteksi`;
}

startBatchBtn.addEventListener('click', () => {
  const urls = batchTextarea.value
    .split(/\r?\n/)
    .map(u => u.trim())
    .filter(u => u.startsWith('http://') || u.startsWith('https://'));

  if (urls.length === 0) {
    showAlert('Masukkan minimal 1 link valid (diawali https://) pada kolom Batch.', 'error');
    return;
  }

  hideAlert();
  const [mode, presetOrRes, container] = batchPresetSelect.value.split('|');

  urls.forEach((u, index) => {
    startDownloadJob({
      url: u,
      title: `Batch Item #${index + 1} (${u.slice(0, 40)}...)`,
      mode,
      resolution: mode === 'video' ? presetOrRes : 'max',
      audioPreset: mode === 'audio' ? presetOrRes : 'wav-16bit',
      container,
      cookiesFromBrowser: cookieBrowserSelect.value,
      badgeLabel: `${mode === 'audio' ? presetOrRes.toUpperCase() : `VIDEO ${presetOrRes.toUpperCase()}`}`
    });
  });

  batchTextarea.value = '';
  batchCountLabel.textContent = '0 link terdeteksi';
});

// IMBAConv Universal Grabber Handlers
imbaconvPasteBtn.addEventListener('click', async () => {
  try {
    const clip = await navigator.clipboard.readText();
    if (clip) {
      imbaconvUrlInput.value = clip.trim();
      analyzeUrl(imbaconvUrlInput.value);
    }
  } catch (_) {
    imbaconvUrlInput.focus();
  }
});

imbaconvAnalyzeBtn.addEventListener('click', () => analyzeUrl(imbaconvUrlInput.value));
imbaconvUrlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    analyzeUrl(imbaconvUrlInput.value);
  }
});

document.querySelectorAll('[data-imbaconv-direct]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const targetUrl = imbaconvUrlInput.value.trim();
    if (!targetUrl) {
      showAlert('Tempel link halaman video situs target terlebih dahulu.', 'error');
      imbaconvUrlInput.focus();
      return;
    }
    hideAlert();
    const fmt = btn.dataset.imbaconvDirect;
    const isAudio = fmt === 'wav' || fmt === 'mp3';
    startDownloadJob({
      url: targetUrl,
      referer: targetUrl,
      title: `IMBAConv Media (${new URL(targetUrl).hostname})`,
      mode: isAudio ? 'audio' : 'video',
      resolution: 'max',
      audioPreset: fmt === 'wav' ? 'wav-24bit' : 'mp3-320',
      container: fmt,
      cookiesFromBrowser: cookieBrowserSelect.value,
      badgeLabel: `IMBACONV ${fmt.toUpperCase()}`
    });
  });
});

// Initialize
checkStatus();
