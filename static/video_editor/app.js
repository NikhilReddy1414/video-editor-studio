'use strict';

/* ─────────────────────────────────────────────────────────────────────────────
   STATE
───────────────────────────────────────────────────────────────────────────── */
const S = {
  projectId:    null,
  project:      null,          // full project object from server
  clips:        [],            // ordered clip objects
  audioTracks:  [],            // timeline audio track objects
  audioLib:     [],            // audio library entries

  selectedId:   null,          // selected clip or audio track id
  selectedType: null,          // 'clip' | 'audio'

  pxPerSec:     80,            // timeline zoom: pixels per second
  playheadSec:  0,             // current playhead position
  totalDur:     0,             // total project duration in seconds

  playing:      false,
  dragState:    null,          // active drag info
  trimState:    null,          // active trim info

  activeClipIdx: -1,           // which clip is currently loaded in preview

  ctxTargetId:  null,
  ctxTargetType: null,

  canvasW:      1080,
  canvasH:      1920,

  undoStack:    [],
  redoStack:    [],

  captions:     [],
  captionStyle: { preset: 'viral_tiktok', position: 'bottom' },

  jobPollTimer: null,
};

/* ─────────────────────────────────────────────────────────────────────────────
   BOOT
───────────────────────────────────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', boot);

async function boot() {
  // Open left panel on media by default
  openPanel('media');
  await createOrLoadProject();
  bindEvents();
  renderTimeline();
  renderRuler();
  syncPreviewAspect();
  loadAudioLibrary();
  loadJobs();
}

/* ─────────────────────────────────────────────────────────────────────────────
   PROJECT INIT
───────────────────────────────────────────────────────────────────────────── */
async function createOrLoadProject() {
  // Check localStorage for a recent project
  const saved = localStorage.getItem('ve_project_id');
  if (saved) {
    try {
      const p = await api(`/api/video-editor/projects/${saved}`);
      applyProject(p);
      return;
    } catch (_) { /* project gone, create new */ }
  }
  const p = await api('/api/video-editor/projects', 'POST', {
    title: 'Untitled Project', canvas_width: 1080, canvas_height: 1920,
  });
  applyProject(p);
}

function applyProject(p) {
  S.project    = p;
  S.projectId  = p.id;
  S.clips      = [...(p.clips || [])].sort((a,b) => a.order - b.order);
  S.audioTracks = [...(p.audio_tracks_on_timeline || [])];
  S.captions   = [...(p.captions || [])];
  S.captionStyle = p.caption_style || { preset: 'viral_tiktok', position: 'bottom' };
  S.canvasW    = p.canvas_width  || 1080;
  S.canvasH    = p.canvas_height || 1920;
  localStorage.setItem('ve_project_id', p.id);
  document.getElementById('projectTitle').value = p.title;
  document.getElementById('canvasBadge').textContent = `${S.canvasW}×${S.canvasH}`;
  syncPreviewAspect();
  recalcDuration();
  renderTimeline();
  renderRuler();
  renderMediaPanel();
}

/* ─────────────────────────────────────────────────────────────────────────────
   API HELPER
───────────────────────────────────────────────────────────────────────────── */
async function api(url, method='GET', body=null) {
  const opts = { method, headers: {} };
  if (body && !(body instanceof FormData)) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  } else if (body instanceof FormData) {
    opts.body = body;
  }
  const res = await fetch(url, opts);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || res.statusText);
  }
  if (res.status === 204) return null;
  return res.json();
}

/* ─────────────────────────────────────────────────────────────────────────────
   TOAST
───────────────────────────────────────────────────────────────────────────── */
let toastTimer;
function toast(msg, isError=false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, 3000);
}

/* ─────────────────────────────────────────────────────────────────────────────
   UPLOAD OVERLAY
───────────────────────────────────────────────────────────────────────────── */
function showUpload(sub='Please wait') {
  document.getElementById('uploadSubText').textContent = sub;
  document.getElementById('uploadOverlay').classList.add('show');
}
function hideUpload() {
  document.getElementById('uploadOverlay').classList.remove('show');
}

/* ─────────────────────────────────────────────────────────────────────────────
   LEFT PANEL SYSTEM
───────────────────────────────────────────────────────────────────────────── */
let currentPanel = null;

function togglePanel(name) {
  if (currentPanel === name) {
    closePanel();
  } else {
    openPanel(name);
  }
}

function openPanel(name) {
  currentPanel = name;
  document.querySelectorAll('.sicon').forEach(el => {
    el.classList.toggle('active', el.dataset.panel === name);
  });
  const lp = document.getElementById('leftPanel');
  lp.classList.add('open');

  // shift center to make room
  document.getElementById('center').style.marginLeft = '240px';
  document.getElementById('timelineSection').style.marginLeft = '240px';

  renderPanelContent(name);
}

function closePanel() {
  currentPanel = null;
  document.querySelectorAll('.sicon').forEach(el => el.classList.remove('active'));
  document.getElementById('leftPanel').classList.remove('open');
  document.getElementById('center').style.marginLeft = '0';
  document.getElementById('timelineSection').style.marginLeft = '0';
  toggleInpaintCanvas(false);
}

function renderPanelContent(name) {
  const title = { media:'Media', audio:'Audio Library', effects:'Effects', animations:'Animations', inpaint:'Watermark Remover', captions:'Captions & Subtitles', export:'Export Jobs', kb:'Keyboard Shortcuts' };
  document.getElementById('lpTitle').textContent = title[name] || name;
  const body = document.getElementById('lpBody');
  body.innerHTML = '';

  if (name !== 'inpaint') toggleInpaintCanvas(false);

  if (name === 'media')   renderMediaPanel();
  if (name === 'audio')   renderAudioPanel();
  if (name === 'effects')    renderEffectsPanel();
  if (name === 'animations') renderAnimationsPanel();
  if (name === 'inpaint')    renderInpaintPanel();
  if (name === 'captions')   renderCaptionsPanel();
  if (name === 'export')     renderJobsPanel();
  if (name === 'kb')      renderKbPanel();
}

/* ── Media Panel ── */
function renderMediaPanel() {
  if (currentPanel !== 'media') return;
  const body = document.getElementById('lpBody');
  body.innerHTML = '';

  // upload zone
  const zone = document.createElement('div');
  zone.className = 'uploadZone';
  zone.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg><p>Click or drag video files here</p>`;
  zone.onclick = () => document.getElementById('videoFileInput').click();
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.style.borderColor='var(--accent)'; });
  zone.addEventListener('dragleave', () => { zone.style.borderColor=''; });
  zone.addEventListener('drop', e => { e.preventDefault(); zone.style.borderColor=''; handleVideoFiles(e.dataTransfer.files); });
  body.appendChild(zone);

  // list clips
  S.clips.forEach(clip => {
    const item = document.createElement('div');
    item.className = 'mediaItem';
    const dur = clip.duration_seconds || 0;
    item.innerHTML = `
      <div class="thumb">
        ${clip.thumbnail_url ? `<img src="${clip.thumbnail_url}" alt="" />` : '🎬'}
      </div>
      <div class="info">
        <div class="name">${escHtml(clip.filename || 'Clip')}</div>
        <div class="meta">${fmtDur(dur)} · ${clip.width||0}×${clip.height||0}</div>
      </div>
      <div class="addBtn" title="Add to timeline">+</div>`;
    item.querySelector('.addBtn').onclick = (e) => { e.stopPropagation(); addClipToTimeline(clip); };
    item.onclick = () => selectItem(clip.id, 'clip');
    body.appendChild(item);
  });
}

/* ── Audio Panel ── */
function renderAudioPanel() {
  const body = document.getElementById('lpBody');
  body.innerHTML = '';

  const zone = document.createElement('div');
  zone.className = 'uploadZone';
  zone.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg><p>Upload music / audio files</p>`;
  zone.onclick = () => document.getElementById('audioFileInput').click();
  body.appendChild(zone);

  if (!S.audioLib.length) {
    const empty = document.createElement('div');
    empty.style.cssText = 'color:var(--text3);font-size:12px;text-align:center;padding:20px 10px';
    empty.textContent = 'No audio yet. Upload a file.';
    body.appendChild(empty);
    return;
  }

  S.audioLib.forEach(entry => {
    const item = document.createElement('div');
    item.className = 'audioItem';
    item.innerHTML = `
      <div class="audioThumb">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
      </div>
      <div class="info">
        <div class="name">${escHtml(entry.display_name)}</div>
        <div class="dur">${fmtDur(entry.duration_seconds||0)}</div>
      </div>
      <div class="audioActions">
        <div class="audioAction" title="Add to timeline" onclick="addAudioToTimeline('${entry.id}')">+</div>
        <div class="audioAction del" title="Delete" onclick="deleteAudioFromLib('${entry.id}')">×</div>
      </div>`;
    body.appendChild(item);
  });
}

/* ── Effects Panel ── */
function renderEffectsPanel() {
  const body = document.getElementById('lpBody');
  body.innerHTML = `
    <div style="color:var(--text3);font-size:12px;padding:8px 4px;margin-bottom:8px">
      Select a clip then apply an effect preset
    </div>
    ${['none','zoom_in','zoom_out'].map(v =>
      `<div class="mediaItem" onclick="applyZoom('${v}')">
        <div class="thumb" style="font-size:20px">${v==='none'?'⬜':v==='zoom_in'?'🔍':'🔎'}</div>
        <div class="info"><div class="name">${v==='none'?'No Zoom':v==='zoom_in'?'Zoom In':'Zoom Out'}</div><div class="meta">Zoom effect</div></div>
      </div>`).join('')}
    <div style="height:1px;background:var(--border);margin:8px 0"></div>
    ${['none','black_and_white','warm_cinematic','high_contrast'].map(v =>
      `<div class="mediaItem" onclick="applyStyle('${v}')">
        <div class="thumb" style="font-size:20px">${{none:'🎨',black_and_white:'⬛',warm_cinematic:'🌅',high_contrast:'🔆'}[v]}</div>
        <div class="info"><div class="name">${{none:'No Style',black_and_white:'Black & White',warm_cinematic:'Warm Cinematic',high_contrast:'High Contrast'}[v]}</div><div class="meta">Style preset</div></div>
      </div>`).join('')}`;
}

/* ── Animations Panel (CapCut-style Fade In / Fade Out) ── */
function renderAnimationsPanel() {
  if (currentPanel !== 'animations') return;
  const body = document.getElementById('lpBody');
  body.innerHTML = '';

  const clip = S.clips.find(c => c.id === S.selectedId && S.selectedType === 'clip');

  if (!clip) {
    body.innerHTML = `<div style="text-align:center;padding:32px 12px;color:var(--text3);font-size:12px;line-height:1.8">
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="opacity:.4;margin-bottom:8px" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>
      <br/>Select a video clip on the<br/>timeline to add animations
    </div>`;
    return;
  }

  // Current values
  // Current values
  let curFadeIn  = clip.fade_in  || 0;
  let curFadeOut = clip.fade_out || 0;
  let curZoom    = clip.zoom_effect || 'none';
  const maxFade  = Math.min(3, ((clip.trim_end||clip.duration_seconds||3) - (clip.trim_start||0)) / 2);

  // Fade presets
  const fadePresets = [
    { id: 'none',     label: 'None',        fi: 0,   fo: 0   },
    { id: 'fade_in',  label: 'Fade In',     fi: 0.5, fo: 0   },
    { id: 'fade_out', label: 'Fade Out',    fi: 0,   fo: 0.5 },
    { id: 'fade_io',  label: 'Fade In+Out', fi: 0.5, fo: 0.5 },
  ];

  // Zoom presets
  const zoomPresets = [
    { id: 'none',     label: 'No Zoom', icon: '⏹' },
    { id: 'zoom_in',  label: 'Zoom In', icon: '🔍+' },
    { id: 'zoom_out', label: 'Zoom Out', icon: '🔍-' },
  ];

  const cardVisuals = {
    none:     'background:var(--surface3)',
    fade_in:  'background:linear-gradient(90deg,rgba(0,0,0,.75) 0%,transparent 100%)',
    fade_out: 'background:linear-gradient(90deg,transparent 0%,rgba(0,0,0,.75) 100%)',
    fade_io:  'background:linear-gradient(90deg,rgba(0,0,0,.75) 0%,transparent 40%,transparent 60%,rgba(0,0,0,.75) 100%)',
  };

  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--text3);padding:8px 8px 6px">
      Clip: <span style="color:var(--text2)">${escHtml(clip.filename||'Clip')}</span>
    </div>

    <!-- Fades Section -->
    <div style="font-size:11px;font-weight:700;color:var(--text);padding:4px 8px;margin-top:4px">Fade Animations</div>
    <div id="fadeGrid" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:4px 8px 12px">
      ${fadePresets.map(p => `
        <div class="fadeCard ${(curFadeIn===0&&curFadeOut===0&&p.id==='none')||(curFadeIn>0&&curFadeOut===0&&p.id==='fade_in')||(curFadeIn===0&&curFadeOut>0&&p.id==='fade_out')||(curFadeIn>0&&curFadeOut>0&&p.id==='fade_io') ? 'aniActive' : ''}"
             data-id="${p.id}" data-fi="${p.fi}" data-fo="${p.fo}"
             style="border-radius:10px;border:1.5px solid var(--border);cursor:pointer;overflow:hidden;transition:.15s">
          <div style="height:44px;${cardVisuals[p.id]};position:relative">
            <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center">
              ${p.id==='none' ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' : ''}
            </div>
          </div>
          <div style="padding:4px 5px;font-size:10px;font-weight:600;color:var(--text2);text-align:center">${p.label}</div>
        </div>`).join('')}
    </div>

    <!-- Fade Sliders -->
    <div id="aniSliders" style="padding:0 8px 12px">
      <div id="aniRowFi">
        <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text2);margin-bottom:4px">
          <span>Fade In Duration</span><span id="aniLabelFi">${curFadeIn.toFixed(1)}s</span>
        </div>
        <input id="aniSliderFi" class="propSlider" type="range" min="0" max="${maxFade.toFixed(1)}" step="0.1" value="${curFadeIn}" style="width:100%;margin-bottom:10px"/>
      </div>

      <div id="aniRowFo">
        <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text2);margin-bottom:4px">
          <span>Fade Out Duration</span><span id="aniLabelFo">${curFadeOut.toFixed(1)}s</span>
        </div>
        <input id="aniSliderFo" class="propSlider" type="range" min="0" max="${maxFade.toFixed(1)}" step="0.1" value="${curFadeOut}" style="width:100%;margin-bottom:10px"/>
      </div>
    </div>

    <!-- Zoom Section -->
    <div style="font-size:11px;font-weight:700;color:var(--text);padding:4px 8px;border-top:1px solid var(--border);padding-top:10px">Zoom Animations</div>
    <div id="zoomGrid" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;padding:8px 8px 16px">
      ${zoomPresets.map(z => `
        <div class="zoomCard ${curZoom===z.id ? 'aniActive' : ''}" data-id="${z.id}"
             style="border-radius:10px;border:1.5px solid var(--border);cursor:pointer;padding:10px 4px;text-align:center;background:var(--surface2);transition:.15s">
          <div style="font-size:16px;margin-bottom:4px">${z.icon}</div>
          <div style="font-size:10px;font-weight:600;color:var(--text2)">${z.label}</div>
        </div>`).join('')}
    </div>
  `;
  body.appendChild(wrap);

  // Card CSS
  if (!document.getElementById('aniCardStyle')) {
    const s = document.createElement('style');
    s.id = 'aniCardStyle';
    s.textContent = `.fadeCard:hover,.zoomCard:hover{border-color:var(--accent)!important;transform:translateY(-1px)}.fadeCard.aniActive,.zoomCard.aniActive{border-color:var(--accent)!important;box-shadow:0 0 0 1px var(--accent);background:var(--surface3)}`;
    document.head.appendChild(s);
  }

  let aniDebounceTimer = null;
  function autoApplyAni() {
    const targetClip = S.clips.find(c => c.id === S.selectedId && S.selectedType === 'clip');
    if (!targetClip) return;

    const fi = +document.getElementById('aniSliderFi')?.value || 0;
    const fo = +document.getElementById('aniSliderFo')?.value || 0;
    const zoomVal = curZoom;

    // Instant local update for 60fps live preview
    targetClip.fade_in = fi;
    targetClip.fade_out = fo;
    targetClip.zoom_effect = zoomVal;

    updateSmoothFades();

    // Auto-save to backend
    clearTimeout(aniDebounceTimer);
    aniDebounceTimer = setTimeout(async () => {
      await patchClip(targetClip.id, { fade_in: fi, fade_out: fo, zoom_effect: zoomVal });
    }, 200);
  }

  // Fade Cards click → instant apply
  document.querySelectorAll('.fadeCard').forEach(card => {
    card.addEventListener('click', () => {
      pushUndoState();
      document.querySelectorAll('.fadeCard').forEach(c => c.classList.remove('aniActive'));
      card.classList.add('aniActive');
      const fi = +card.dataset.fi;
      const fo = +card.dataset.fo;
      document.getElementById('aniSliderFi').value = fi;
      document.getElementById('aniSliderFo').value = fo;
      document.getElementById('aniLabelFi').textContent = fi.toFixed(1)+'s';
      document.getElementById('aniLabelFo').textContent = fo.toFixed(1)+'s';
      autoApplyAni();
    });
  });

  // Zoom Cards click → instant apply
  document.querySelectorAll('.zoomCard').forEach(card => {
    card.addEventListener('click', () => {
      pushUndoState();
      document.querySelectorAll('.zoomCard').forEach(c => c.classList.remove('aniActive'));
      card.classList.add('aniActive');
      curZoom = card.dataset.id;
      autoApplyAni();
    });
  });

  // Sliders input → instant apply
  document.getElementById('aniSliderFi').oninput = e => {
    document.getElementById('aniLabelFi').textContent = (+e.target.value).toFixed(1)+'s';
    syncFadeCards();
    autoApplyAni();
  };
  document.getElementById('aniSliderFo').oninput = e => {
    document.getElementById('aniLabelFo').textContent = (+e.target.value).toFixed(1)+'s';
    syncFadeCards();
    autoApplyAni();
  };

  function syncFadeCards() {
    const fi = +document.getElementById('aniSliderFi').value;
    const fo = +document.getElementById('aniSliderFo').value;
    const active = fi===0&&fo===0?'none':fi>0&&fo===0?'fade_in':fi===0&&fo>0?'fade_out':'fade_io';
    document.querySelectorAll('.fadeCard').forEach(c => c.classList.toggle('aniActive', c.dataset.id===active));
  }
}

/* ── Watermark Remover / Eraser Panel ── */
let inpaintEventsBound = false;
let inpaintDrawing = false;
let inpaintStart = { x: 0, y: 0 };
let inpaintCurrentRect = null;
let inpaintHighlightIdx = -1;

const REGION_COLORS = [
  { border: '#ef4444', fill: 'rgba(239, 68, 68, 0.25)', label: 'Region 1' },
  { border: '#f59e0b', fill: 'rgba(245, 158, 11, 0.25)', label: 'Region 2' },
  { border: '#10b981', fill: 'rgba(16, 185, 129, 0.25)', label: 'Region 3' },
  { border: '#3b82f6', fill: 'rgba(59, 130, 246, 0.25)', label: 'Region 4' },
  { border: '#ec4899', fill: 'rgba(236, 72, 153, 0.25)', label: 'Region 5' },
];

/* ── Captions Panel & Overlay ── */
function renderCaptionsPanel() {
  if (currentPanel !== 'captions') return;
  const body = document.getElementById('lpBody');
  body.innerHTML = '';

  const wrap = document.createElement('div');
  wrap.style.padding = '8px';

  const style = S.captionStyle || { preset: 'viral_tiktok', position_pct: 80, font_name: 'Playfair Display', font_size: 28, text_color: '#ffff00', outline_color: '#000000', mode: 'single_word', text_case: 'upper' };
  const caps = S.captions || [];

  wrap.innerHTML = `
    <div style="margin-bottom:12px">
      <button onclick="autoTranscribeCaptions()" id="btnAutoTranscribe" style="width:100%;padding:10px;border-radius:var(--radius);background:linear-gradient(135deg,var(--purple),var(--accent));border:none;color:#fff;font-weight:700;font-size:12px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;box-shadow:0 4px 12px rgba(168,85,247,0.3)">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>
        <span>✨ Auto-Generate AI Captions</span>
      </button>
    </div>

    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--text3);margin-bottom:6px">Caption Display Mode</div>
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;margin-bottom:12px">
      <button onclick="updateCaptionStyle('mode','single_word')" style="padding:6px 2px;font-size:10px;font-weight:700;cursor:pointer;border-radius:var(--radius2);background:${style.mode === 'single_word' || !style.mode ? 'var(--surface3)' : 'var(--surface2)'};color:${style.mode === 'single_word' || !style.mode ? 'var(--text)' : 'var(--text3)'};border:1px solid ${style.mode === 'single_word' || !style.mode ? 'var(--purple)' : 'var(--border)'}">🔤 1 Word / Frame</button>
      <button onclick="updateCaptionStyle('mode','word')" style="padding:6px 2px;font-size:10px;font-weight:700;cursor:pointer;border-radius:var(--radius2);background:${style.mode === 'word' ? 'var(--surface3)' : 'var(--surface2)'};color:${style.mode === 'word' ? 'var(--text)' : 'var(--text3)'};border:1px solid ${style.mode === 'word' ? 'var(--purple)' : 'var(--border)'}">⚡ Karaoke</button>
      <button onclick="updateCaptionStyle('mode','phrase')" style="padding:6px 2px;font-size:10px;font-weight:700;cursor:pointer;border-radius:var(--radius2);background:${style.mode === 'phrase' ? 'var(--surface3)' : 'var(--surface2)'};color:${style.mode === 'phrase' ? 'var(--text)' : 'var(--text3)'};border:1px solid ${style.mode === 'phrase' ? 'var(--purple)' : 'var(--border)'}">📝 Phrase</button>
    </div>

    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--text3);margin-bottom:6px">Letter Casing</div>
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:4px;margin-bottom:12px">
      <button onclick="updateCaptionStyle('text_case','upper')" style="padding:6px 2px;font-size:10px;font-weight:700;cursor:pointer;border-radius:var(--radius2);background:${style.text_case === 'upper' || !style.text_case ? 'var(--surface3)' : 'var(--surface2)'};color:${style.text_case === 'upper' || !style.text_case ? 'var(--text)' : 'var(--text3)'};border:1px solid ${style.text_case === 'upper' || !style.text_case ? 'var(--purple)' : 'var(--border)'}">UPPER</button>
      <button onclick="updateCaptionStyle('text_case','lower')" style="padding:6px 2px;font-size:10px;font-weight:700;cursor:pointer;border-radius:var(--radius2);background:${style.text_case === 'lower' ? 'var(--surface3)' : 'var(--surface2)'};color:${style.text_case === 'lower' ? 'var(--text)' : 'var(--text3)'};border:1px solid ${style.text_case === 'lower' ? 'var(--purple)' : 'var(--border)'}">lower</button>
      <button onclick="updateCaptionStyle('text_case','title')" style="padding:6px 2px;font-size:10px;font-weight:700;cursor:pointer;border-radius:var(--radius2);background:${style.text_case === 'title' ? 'var(--surface3)' : 'var(--surface2)'};color:${style.text_case === 'title' ? 'var(--text)' : 'var(--text3)'};border:1px solid ${style.text_case === 'title' ? 'var(--purple)' : 'var(--border)'}">Title</button>
      <button onclick="updateCaptionStyle('text_case','normal')" style="padding:6px 2px;font-size:10px;font-weight:700;cursor:pointer;border-radius:var(--radius2);background:${style.text_case === 'normal' ? 'var(--surface3)' : 'var(--surface2)'};color:${style.text_case === 'normal' ? 'var(--text)' : 'var(--text3)'};border:1px solid ${style.text_case === 'normal' ? 'var(--purple)' : 'var(--border)'}">Normal</button>
    </div>

    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--text3);margin-bottom:6px">Preset Style</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:12px">
      <div onclick="updateCaptionStyle('preset','viral_tiktok')" class="capStyleCard ${style.preset === 'viral_tiktok' ? 'active' : ''}">
        <span style="font-size:11px;font-weight:800;color:#ffff00;text-shadow:1px 1px 0 #000">🟡 TikTok Viral</span>
        <span style="font-size:9px;color:var(--text3)">Bold Yellow &amp; Stroke</span>
      </div>
      <div onclick="updateCaptionStyle('preset','classic_pill')" class="capStyleCard ${style.preset === 'classic_pill' ? 'active' : ''}">
        <span style="font-size:11px;font-weight:700;color:#fff;background:rgba(0,0,0,0.6);padding:2px 4px;border-radius:4px">⬜ Classic Pill</span>
        <span style="font-size:9px;color:var(--text3)">White with Dark Box</span>
      </div>
      <div onclick="updateCaptionStyle('preset','neon_cyber')" class="capStyleCard ${style.preset === 'neon_cyber' ? 'active' : ''}">
        <span style="font-size:11px;font-weight:800;color:#e0e7ff;text-shadow:0 0 6px #a855f7">🔮 Neon Cyber</span>
        <span style="font-size:9px;color:var(--text3)">Glowing Purple</span>
      </div>
      <div onclick="updateCaptionStyle('preset','minimal')" class="capStyleCard ${style.preset === 'minimal' ? 'active' : ''}">
        <span style="font-size:11px;font-weight:600;color:#fff">⚪ Minimalist</span>
        <span style="font-size:9px;color:var(--text3)">Clean White Outline</span>
      </div>
    </div>

    <div style="background:var(--surface2);border:1px solid var(--border);border-radius:var(--radius);padding:10px;margin-bottom:12px;display:flex;flex-direction:column;gap:8px">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--text3)">Typography &amp; Position</div>
      
      <div style="display:flex;flex-direction:column;gap:3px">
        <label style="font-size:10px;color:var(--text3)">Font Family</label>
        <select id="capFontSelect" onchange="updateCaptionStyle('font_name', this.value)" style="width:100%;background:var(--bg3);border:1px solid var(--border);color:var(--text);border-radius:var(--radius2);padding:5px 8px;font-size:11px;font-family:inherit">
          <option value="Playfair Display" ${style.font_name === 'Playfair Display' ? 'selected' : ''}>Playfair Display</option>
          <option value="Poppins" ${style.font_name === 'Poppins' ? 'selected' : ''}>Poppins</option>
          <option value="Inter" ${style.font_name === 'Inter' ? 'selected' : ''}>Inter</option>
          <option value="Montserrat" ${style.font_name === 'Montserrat' ? 'selected' : ''}>Montserrat</option>
          <option value="Bebas Neue" ${style.font_name === 'Bebas Neue' ? 'selected' : ''}>Bebas Neue</option>
          <option value="Outfit" ${style.font_name === 'Outfit' ? 'selected' : ''}>Outfit</option>
          <option value="Impact" ${style.font_name === 'Impact' ? 'selected' : ''}>Impact</option>
          <option value="Arial" ${style.font_name === 'Arial' ? 'selected' : ''}>Arial</option>
          <option value="Roboto" ${style.font_name === 'Roboto' ? 'selected' : ''}>Roboto</option>
        </select>
      </div>

      <div style="display:flex;flex-direction:column;gap:3px">
        <div style="display:flex;justify-content:space-between;font-size:10px;color:var(--text3)">
          <span>Font Size</span>
          <span style="color:var(--text)">${style.font_size || 28}px</span>
        </div>
        <input type="range" min="14" max="72" value="${style.font_size || 28}" oninput="updateCaptionStyle('font_size', parseInt(this.value))" style="width:100%;accent-color:var(--purple)" />
      </div>

      <div style="display:flex;flex-direction:column;gap:3px">
        <div style="display:flex;justify-content:space-between;font-size:10px;color:var(--text3)">
          <span>Vertical Position</span>
          <span style="color:var(--text)">${style.position_pct !== undefined ? style.position_pct : 80}%</span>
        </div>
        <input type="range" min="10" max="90" value="${style.position_pct !== undefined ? style.position_pct : 80}" oninput="updateCaptionStyle('position_pct', parseInt(this.value))" style="width:100%;accent-color:var(--purple)" />
        <div style="display:flex;gap:4px;margin-top:2px">
          <button onclick="updateCaptionStyle('position_pct',15)" style="flex:1;padding:2px;font-size:9px;background:var(--bg3);border:1px solid var(--border);color:var(--text2);border-radius:3px;cursor:pointer">Top (15%)</button>
          <button onclick="updateCaptionStyle('position_pct',50)" style="flex:1;padding:2px;font-size:9px;background:var(--bg3);border:1px solid var(--border);color:var(--text2);border-radius:3px;cursor:pointer">Mid (50%)</button>
          <button onclick="updateCaptionStyle('position_pct',80)" style="flex:1;padding:2px;font-size:9px;background:var(--bg3);border:1px solid var(--border);color:var(--text2);border-radius:3px;cursor:pointer">Bot (80%)</button>
        </div>
      </div>

      <div style="display:flex;align-items:center;gap:12px;margin-top:2px">
        <div style="flex:1;display:flex;align-items:center;gap:6px">
          <input type="color" value="${style.text_color || '#ffff00'}" onchange="updateCaptionStyle('text_color', this.value)" style="width:28px;height:24px;border:none;border-radius:4px;cursor:pointer;background:none" />
          <span style="font-size:10px;color:var(--text2)">Text Color</span>
        </div>
        <div style="flex:1;display:flex;align-items:center;gap:6px">
          <input type="color" value="${style.outline_color || '#000000'}" onchange="updateCaptionStyle('outline_color', this.value)" style="width:28px;height:24px;border:none;border-radius:4px;cursor:pointer;background:none" />
          <span style="font-size:10px;color:var(--text2)">Outline Color</span>
        </div>
      </div>
    </div>

    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
      <span style="font-size:11px;font-weight:700;color:var(--text)">Captions (${caps.length})</span>
      <button onclick="addCaptionSegment()" style="background:var(--surface2);border:1px solid var(--border);color:var(--text);padding:4px 8px;border-radius:var(--radius2);font-size:11px;cursor:pointer">+ Add Line</button>
    </div>

    <div id="captionList" style="display:flex;flex-direction:column;gap:8px">
      ${caps.length === 0 ? `<div style="text-align:center;padding:24px 12px;color:var(--text3);font-size:11px;line-height:1.6">No captions generated yet.<br/>Click <b>✨ Auto-Generate AI Captions</b> above or add lines manually.</div>` :
        caps.map((c, idx) => `
          <div style="background:var(--surface2);border:1px solid var(--border);border-radius:var(--radius);padding:8px 10px;display:flex;flex-direction:column;gap:6px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
              <div style="display:flex;align-items:center;gap:4px;font-size:10px;color:var(--text3)">
                <input type="number" step="0.1" value="${c.start_sec}" onchange="updateCaptionSegment(${idx}, 'start_sec', parseFloat(this.value))" style="width:50px;background:var(--bg3);border:1px solid var(--border);color:var(--text);border-radius:3px;padding:2px 4px;font-size:10px" />s
                <span>→</span>
                <input type="number" step="0.1" value="${c.end_sec}" onchange="updateCaptionSegment(${idx}, 'end_sec', parseFloat(this.value))" style="width:50px;background:var(--bg3);border:1px solid var(--border);color:var(--text);border-radius:3px;padding:2px 4px;font-size:10px" />s
              </div>
              <button onclick="deleteCaptionSegment(${idx})" style="background:none;border:none;color:var(--red);cursor:pointer;font-size:13px" title="Delete caption">✕</button>
            </div>
            <textarea onchange="updateCaptionSegment(${idx}, 'text', this.value)" style="width:100%;height:38px;background:var(--bg3);border:1px solid var(--border);color:var(--text);border-radius:var(--radius2);padding:4px 6px;font-size:11px;font-family:inherit;resize:none">${escHtml(c.text)}</textarea>
          </div>
        `).join('')
      }
    </div>
  `;
  body.appendChild(wrap);
  loadCaptionsFonts();
}

async function loadCaptionsFonts() {
  try {
    const res = await api('/api/video-editor/fonts');
    if (res && res.fonts && res.fonts.length > 0) {
      const sel = document.getElementById('capFontSelect');
      if (sel) {
        const currFont = (S.captionStyle || {}).font_name || 'Arial';
        sel.innerHTML = res.fonts.map(f => `<option value="${escHtml(f.name)}" ${currFont === f.name ? 'selected' : ''}>${escHtml(f.name)}</option>`).join('');
      }
    }
  } catch(e) {}
}

async function autoTranscribeCaptions() {
  const btn = document.getElementById('btnAutoTranscribe');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span>⏳ Transcribing audio with AI...</span>';
  }
  try {
    pushUndoState();
    const res = await api(`/api/video-editor/projects/${S.projectId}/transcribe`, 'POST');
    S.captions = res.captions || [];
    renderCaptionsPanel();
    renderTimeline();
    updateCaptionOverlay();
    toast('Captions generated! ✨');
  } catch(e) {
    toast(e.message || 'Transcription failed', true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg><span>✨ Auto-Generate AI Captions</span>';
    }
  }
}

async function updateCaptionStyle(key, val) {
  pushUndoState();
  S.captionStyle = S.captionStyle || {};
  S.captionStyle[key] = val;
  await saveCaptionsToBackend();
  renderCaptionsPanel();
  updateCaptionOverlay();
}

async function addCaptionSegment() {
  pushUndoState();
  const start = Math.round(S.playheadSec * 10) / 10;
  S.captions.push({
    id: 'cap_' + Date.now(),
    start_sec: start,
    end_sec: start + 2.5,
    text: 'New Subtitle'
  });
  await saveCaptionsToBackend();
  renderCaptionsPanel();
  renderTimeline();
  updateCaptionOverlay();
}

async function updateCaptionSegment(idx, key, val) {
  if (S.captions[idx]) {
    pushUndoState();
    S.captions[idx][key] = val;
    await saveCaptionsToBackend();
    renderTimeline();
    updateCaptionOverlay();
  }
}

async function deleteCaptionSegment(idx) {
  pushUndoState();
  S.captions.splice(idx, 1);
  await saveCaptionsToBackend();
  renderCaptionsPanel();
  renderTimeline();
  updateCaptionOverlay();
}

async function saveCaptionsToBackend() {
  try {
    S.captionStyle = S.captionStyle || {};
    const wrap = document.getElementById('videoWrapper');
    if (wrap && wrap.clientHeight > 0) {
      S.captionStyle.preview_height = wrap.clientHeight;
    }
    await api(`/api/video-editor/projects/${S.projectId}`, 'PATCH', {
      captions: S.captions,
      caption_style: S.captionStyle
    });
  } catch(e) {}
}

function updateCaptionOverlay() {
  const overlay = document.getElementById('subtitleOverlay');
  if (!overlay) return;

  const t = S.playheadSec;
  const activeCap = (S.captions || []).find(c => t >= c.start_sec && t <= c.end_sec);

  if (!activeCap || !activeCap.text) {
    overlay.innerHTML = '';
    return;
  }

  const style = S.captionStyle || {};
  const preset = style.preset || 'viral_tiktok';
  const posPct = style.position_pct !== undefined ? style.position_pct : 80;
  const fontName = style.font_name || 'Arial';
  const fontSize = style.font_size || 28;
  const textColor = style.text_color || (preset === 'viral_tiktok' ? '#ffff00' : '#ffffff');
  const outlineColor = style.outline_color || '#000000';
  const mode = style.mode || 'single_word';

  overlay.style.top = posPct + '%';
  overlay.style.bottom = 'auto';
  overlay.style.transform = 'translateY(-50%)';

  function formatTextCase(txt, tc) {
    if (!txt) return '';
    if (tc === 'upper') return txt.toUpperCase();
    if (tc === 'lower') return txt.toLowerCase();
    if (tc === 'title') return txt.replace(/\b\w+/g, w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
    return txt;
  }

  const textCase = style.text_case || 'upper';

  let html = '';
  if (mode === 'single_word' && activeCap.words && activeCap.words.length > 0) {
    const singleWord = activeCap.words.find(w => t >= w.start && t <= w.end);
    if (singleWord) {
      html = escHtml(formatTextCase(singleWord.word, textCase));
    }
  } else if (mode === 'word' && activeCap.words && activeCap.words.length > 0) {
    html = activeCap.words.map(w => {
      const isWordActive = (t >= w.start && t <= w.end);
      const formattedWord = formatTextCase(w.word, textCase);
      if (isWordActive) {
        return `<span style="color:#00ffff;text-shadow:0 0 10px #00ffff;transform:scale(1.1);display:inline-block">${escHtml(formattedWord)}</span>`;
      }
      return escHtml(formattedWord);
    }).join(' ');
  } else {
    html = escHtml(formatTextCase(activeCap.text, textCase));
  }

  if (!html) {
    overlay.innerHTML = '';
    return;
  }

  const customStyle = `font-family:'${fontName}', sans-serif; font-size:${fontSize}px; color:${textColor}; text-shadow:2px 2px 0 ${outlineColor}, -2px -2px 0 ${outlineColor}, 2px -2px 0 ${outlineColor}, -2px 2px 0 ${outlineColor};`;

  overlay.innerHTML = `<div class="sub-${preset}" style="${customStyle}">${html}</div>`;
}

function getVideoRenderedRect() {
  const v = document.getElementById('previewVideo');
  const container = document.getElementById('videoWrapper');
  if (!v || !v.videoWidth || !v.videoHeight || !container) {
    return { left: 0, top: 0, width: container ? container.clientWidth : 0, height: container ? container.clientHeight : 0 };
  }
  const containerW = container.clientWidth;
  const containerH = container.clientHeight;
  const videoAR = v.videoWidth / v.videoHeight;
  const containerAR = containerW / containerH;

  let renderW, renderH, renderX, renderY;
  if (containerAR > videoAR) {
    renderH = containerH;
    renderW = renderH * videoAR;
    renderX = (containerW - renderW) / 2;
    renderY = 0;
  } else {
    renderW = containerW;
    renderH = renderW / videoAR;
    renderX = 0;
    renderY = (containerH - renderH) / 2;
  }
  return { left: renderX, top: renderY, width: renderW, height: renderH };
}

function syncInpaintCanvasPosition() {
  const c = document.getElementById('inpaintCanvas');
  if (!c) return;
  const rect = getVideoRenderedRect();
  c.style.position = 'absolute';
  c.style.left = rect.left + 'px';
  c.style.top = rect.top + 'px';
  c.style.width = rect.width + 'px';
  c.style.height = rect.height + 'px';
}

function toggleInpaintCanvas(show) {
  const c = document.getElementById('inpaintCanvas');
  if (!c) return;
  if (show) {
    c.style.display = 'block';
    c.style.pointerEvents = 'auto';
    syncInpaintCanvasPosition();
    initInpaintCanvasEvents();
    drawInpaintOverlay();
  } else {
    c.style.display = 'none';
    c.style.pointerEvents = 'none';
    inpaintHighlightIdx = -1;
  }
}

function getSelectedInpaintClip() {
  return S.clips.find(c => c.id === S.selectedId && S.selectedType === 'clip') || S.clips[S.activeClipIdx] || S.clips[0];
}

function selectInpaintRegionCard(idx) {
  if (inpaintHighlightIdx === idx) {
    inpaintHighlightIdx = -1;
  } else {
    inpaintHighlightIdx = idx;
  }
  renderInpaintPanel();
  drawInpaintOverlay();
}

function renderInpaintPanel() {
  if (currentPanel !== 'inpaint') return;
  const body = document.getElementById('lpBody');
  body.innerHTML = '';

  const clip = getSelectedInpaintClip();

  if (!clip) {
    body.innerHTML = `<div style="text-align:center;padding:32px 12px;color:var(--text3);font-size:12px;line-height:1.8">
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="opacity:.4;margin-bottom:8px" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20H7L3 16C2 15 2 13 3 12L13 2C14 1 16 1 17 2L21 6C22 7 22 9 21 10L14 17"/><path d="M18 13L11 6"/></svg>
      <br/>Select a video clip on the<br/>timeline to erase watermarks
    </div>`;
    toggleInpaintCanvas(false);
    return;
  }

  toggleInpaintCanvas(true);
  const regions = clip.watermark_regions || [];

  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--text3);padding:8px 8px 6px">
      Target Clip: <span style="color:var(--text2)">${escHtml(clip.filename||'Clip')}</span>
    </div>

    <div style="background:var(--surface2);border:1px solid var(--border);border-radius:var(--radius);padding:10px 12px;margin:4px 8px 12px;font-size:11px;color:var(--text2);line-height:1.5">
      <div style="font-weight:700;color:var(--text);margin-bottom:4px;display:flex;align-items:center;gap:6px">
        <span>🧹 How to erase watermarks:</span>
      </div>
      Click and drag directly over the <b>video preview player</b> to draw bounding boxes over watermarks to erase.<br/>
      <span style="font-size:10px;color:var(--text3);display:inline-block;margin-top:4px">💡 Click any region below to show its box on the video.</span>
    </div>

    <div style="font-size:11px;font-weight:700;color:var(--text);padding:4px 8px">Erase Regions (${regions.length})</div>
    <div id="inpaintRegionList" style="display:flex;flex-direction:column;gap:8px;padding:6px 8px 12px">
      ${regions.length === 0 ? `
        <div style="display:flex;align-items:center;padding:10px;background:var(--surface2);border:1px dashed var(--border);border-radius:var(--radius);font-size:11px;color:var(--text3)">
          <span>No erase regions drawn. Click &amp; drag on video preview player to erase.</span>
        </div>` :
        regions.map((r, i) => {
          const c = REGION_COLORS[i % REGION_COLORS.length];
          const isSel = inpaintHighlightIdx === i;
          return `
            <div onclick="selectInpaintRegionCard(${i})" style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;background:${isSel ? 'var(--surface3)' : 'var(--surface2)'};border:1.5px solid ${isSel ? c.border : 'var(--border)'};border-radius:var(--radius);font-size:11px;cursor:pointer;transition:.15s">
              <div style="display:flex;align-items:center;gap:8px">
                <span style="width:10px;height:10px;border-radius:50%;background:${c.border};box-shadow:${isSel ? '0 0 8px '+c.border : 'none'}"></span>
                <span style="font-weight:600;color:${isSel ? 'var(--text)' : 'var(--text2)'}">Region ${i + 1} ${isSel ? '(Selected)' : ''}</span>
              </div>
              <div style="display:flex;align-items:center;gap:8px">
                <span style="color:var(--text3);font-size:10px">${Math.round(r.w)}×${Math.round(r.h)}px</span>
                <button onclick="event.stopPropagation(); clearInpaintRegion(${i})" style="background:none;border:none;color:var(--red);cursor:pointer;font-size:14px;padding:0 2px" title="Remove region">✕</button>
              </div>
            </div>`;
        }).join('')}
    </div>

    ${regions.length > 0 ? `
      <div style="padding:0 8px 12px">
        <button onclick="clearAllInpaintRegions()" style="width:100%;padding:8px;border-radius:var(--radius2);background:rgba(239,68,68,.12);border:1px solid rgba(239,68,68,.3);color:var(--red);font-weight:600;font-size:12px;cursor:pointer">
          Clear All Regions
        </button>
      </div>` : ''}
  `;
  body.appendChild(wrap);
}

async function clearInpaintRegion(idx) {
  const clip = getSelectedInpaintClip();
  if (!clip) return;
  pushUndoState();
  clip.watermark_regions = clip.watermark_regions || [];
  clip.watermark_regions.splice(idx, 1);
  if (inpaintHighlightIdx === idx) inpaintHighlightIdx = -1;
  else if (inpaintHighlightIdx > idx) inpaintHighlightIdx--;
  await patchClip(clip.id, { watermark_regions: clip.watermark_regions });
  renderInpaintPanel();
  drawInpaintOverlay();
}

async function clearAllInpaintRegions() {
  const clip = getSelectedInpaintClip();
  if (!clip) return;
  pushUndoState();
  clip.watermark_regions = [];
  inpaintHighlightIdx = -1;
  await patchClip(clip.id, { watermark_regions: [] });
  renderInpaintPanel();
  drawInpaintOverlay();
}

function initInpaintCanvasEvents() {
  const canvas = document.getElementById('inpaintCanvas');
  if (!canvas || inpaintEventsBound) return;
  inpaintEventsBound = true;

  function getCanvasXY(e) {
    const rect = canvas.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: (clientX - rect.left) * (canvas.width / rect.width),
      y: (clientY - rect.top) * (canvas.height / rect.height)
    };
  }

  function startDraw(e) {
    const clip = getSelectedInpaintClip();
    if (!clip) return;
    inpaintDrawing = true;
    inpaintStart = getCanvasXY(e);
    inpaintCurrentRect = { x: inpaintStart.x, y: inpaintStart.y, w: 0, h: 0 };
  }

  function moveDraw(e) {
    if (!inpaintDrawing) return;
    const pos = getCanvasXY(e);
    inpaintCurrentRect.x = Math.min(inpaintStart.x, pos.x);
    inpaintCurrentRect.y = Math.min(inpaintStart.y, pos.y);
    inpaintCurrentRect.w = Math.abs(pos.x - inpaintStart.x);
    inpaintCurrentRect.h = Math.abs(pos.y - inpaintStart.y);
    drawInpaintOverlay();
  }

  async function endDraw() {
    if (!inpaintDrawing) return;
    inpaintDrawing = false;
    const r = inpaintCurrentRect;
    inpaintCurrentRect = null;
    if (r && r.w >= 5 && r.h >= 5) {
      const clip = getSelectedInpaintClip();
      if (clip) {
        pushUndoState();
        clip.watermark_regions = clip.watermark_regions || [];
        const newRegion = {
          x: Math.round(r.x),
          y: Math.round(r.y),
          w: Math.round(r.w),
          h: Math.round(r.h),
          canvas_w: canvas.width,
          canvas_h: canvas.height
        };
        (S.clips || []).forEach(c => {
          c.watermark_regions = c.watermark_regions || [];
          c.watermark_regions.push(newRegion);
          patchClip(c.id, { watermark_regions: c.watermark_regions, canvas_w: canvas.width, canvas_h: canvas.height });
        });
        inpaintHighlightIdx = -1; // Don't show box overlay after drawing, keep clean!
        renderInpaintPanel();
        toast('Region applied across all clips ✓');
      }
    }
    drawInpaintOverlay();
  }

  canvas.addEventListener('mousedown', startDraw);
  canvas.addEventListener('mousemove', moveDraw);
  canvas.addEventListener('mouseup', endDraw);
  canvas.addEventListener('mouseleave', endDraw);
  canvas.addEventListener('touchstart', e => { e.preventDefault(); startDraw(e); }, { passive: false });
  canvas.addEventListener('touchmove', e => { e.preventDefault(); moveDraw(e); }, { passive: false });
  canvas.addEventListener('touchend', e => { e.preventDefault(); endDraw(); }, { passive: false });
}

function drawInpaintOverlay() {
  const canvas = document.getElementById('inpaintCanvas');
  if (!canvas || canvas.style.display === 'none') return;
  syncInpaintCanvasPosition();
  const ctx = canvas.getContext('2d');

  if (video.videoWidth && video.videoHeight) {
    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
    }
  } else {
    canvas.width = 1280;
    canvas.height = 720;
  }

  // Clear canvas so it remains 100% transparent over the playing <video>
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const clip = getSelectedInpaintClip();
  const regions = clip?.watermark_regions || [];

  // 1. Render inpaint patch over regions using an offscreen canvas and copy ONLY the patched pixels!
  if (regions.length > 0 && video.readyState >= 2) {
    try {
      const off = document.createElement('canvas');
      off.width = canvas.width;
      off.height = canvas.height;
      const offCtx = off.getContext('2d');
      offCtx.drawImage(video, 0, 0, canvas.width, canvas.height);

      regions.forEach(r => {
        applyIDWInpaintPreview(offCtx, canvas.width, canvas.height, r);
        const rx = Math.max(0, Math.floor(r.x));
        const ry = Math.max(0, Math.floor(r.y));
        const rw = Math.min(canvas.width - rx, Math.ceil(r.w));
        const rh = Math.min(canvas.height - ry, Math.ceil(r.h));
        if (rw > 0 && rh > 0) {
          const patchData = offCtx.getImageData(rx, ry, rw, rh);
          ctx.putImageData(patchData, rx, ry);
        }
      });
    } catch(e) {}
  }

  // 2. Draw selection box overlay ONLY if user explicitly clicked a region card from the left panel
  if (inpaintHighlightIdx >= 0 && regions[inpaintHighlightIdx]) {
    const r = regions[inpaintHighlightIdx];
    const c = REGION_COLORS[inpaintHighlightIdx % REGION_COLORS.length] || REGION_COLORS[0];
    ctx.save();
    ctx.fillStyle = c.fill;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = c.border;
    ctx.lineWidth = 3;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    ctx.setLineDash([]);
    ctx.font = 'bold 14px sans-serif';
    ctx.fillStyle = c.border;
    ctx.fillText(`Region ${inpaintHighlightIdx + 1}`, r.x + 6, r.y + 18);
    ctx.restore();
  }

  // 3. Draw active rectangle currently being drawn with mouse
  if (inpaintDrawing && inpaintCurrentRect) {
    const r = inpaintCurrentRect;
    const c = REGION_COLORS[regions.length % REGION_COLORS.length] || REGION_COLORS[0];
    ctx.save();
    ctx.fillStyle = c.fill;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = c.border;
    ctx.lineWidth = 3;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    ctx.restore();
  }
}

function applyIDWInpaintPreview(ctx, cW, cH, region) {
  const { x: rx, y: ry, w: rw, h: rh } = region;
  const x0 = Math.max(0, Math.floor(rx)), y0 = Math.max(0, Math.floor(ry));
  const x1 = Math.min(cW, Math.ceil(rx + rw)), y1 = Math.min(cH, Math.ceil(ry + rh));
  if (x1 <= x0 || y1 <= y0) return;

  const step = Math.max(1, Math.round(Math.min(rw, rh) / 40));
  const samples = [];
  for (let bx = x0; bx < x1; bx += step) {
    if (y0 > 0) samples.push({ x: bx, y: y0 - 1 });
    if (y1 < cH) samples.push({ x: bx, y: y1 });
  }
  for (let by = y0; by < y1; by += step) {
    if (x0 > 0) samples.push({ x: x0 - 1, y: by });
    if (x1 < cW) samples.push({ x: x1, y: by });
  }
  if (!samples.length) return;

  const id = ctx.getImageData(0, 0, cW, cH);
  const d = id.data;
  const sc = samples.map(s => {
    const i = (s.y * cW + s.x) * 4;
    return { x: s.x, y: s.y, r: d[i], g: d[i + 1], b: d[i + 2] };
  });
  const out = ctx.createImageData(x1 - x0, y1 - y0);
  const od = out.data;

  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      let wS = 0, rr = 0, gg = 0, bb = 0;
      for (let k = 0; k < sc.length; k++) {
        const s = sc[k], dx = px - s.x, dy = py - s.y, d2 = dx * dx + dy * dy;
        if (d2 < 0.5) { rr = s.r; gg = s.g; bb = s.b; wS = 1; break; }
        const w = 1 / d2; rr += s.r * w; gg += s.g * w; bb += s.b * w; wS += w;
      }
      const oi = ((py - y0) * (x1 - x0) + (px - x0)) * 4;
      od[oi] = rr / wS; od[oi + 1] = gg / wS; od[oi + 2] = bb / wS; od[oi + 3] = 255;
    }
  }
  ctx.putImageData(out, x0, y0);
}

/* ─────────────────────────────────────────────────────────────────────────────
   CAPCUT-STYLE CROP TOOL
───────────────────────────────────────────────────────────────────────────── */
let cropState = {
  clipId: null,
  ratio: 'free',
  box: { x: 0, y: 0, w: 1, h: 1 },
  dragging: false,
  dragType: null,
  dragStart: { x: 0, y: 0 },
  startBox: { x: 0, y: 0, w: 1, h: 1 },
  eventsBound: false
};

function openCropModal() {
  const targetId = S.selectedId || S.ctxTargetId;
  const clip = S.clips.find(c => c.id === targetId) || S.clips[S.activeClipIdx] || S.clips[0];

  if (!clip) {
    toast("Select a video clip on the timeline to crop", true);
    return;
  }

  cropState.clipId = clip.id;
  cropState.ratio = 'free';
  const cw = clip.crop_w || 0;
  const ch = clip.crop_h || 0;
  if (cw > 0 && ch > 0) {
    cropState.box = { x: clip.crop_x || 0, y: clip.crop_y || 0, w: cw, h: ch };
  } else {
    cropState.box = { x: 0, y: 0, w: 1, h: 1 };
  }

  document.querySelectorAll('.cropRatioBtn').forEach(b => {
    b.classList.toggle('active', b.dataset.ratio === 'free');
  });

  openModal('cropModal');
  initCropCanvasEvents();
  drawCropCanvas();
}

function setCropRatio(ratio) {
  cropState.ratio = ratio;
  document.querySelectorAll('.cropRatioBtn').forEach(b => {
    b.classList.toggle('active', b.dataset.ratio === ratio);
  });

  if (ratio === 'free') {
    drawCropCanvas();
    return;
  }

  const parts = ratio.split(':').map(Number);
  const targetAr = parts[0] / parts[1];

  let w = cropState.box.w;
  let h = w / targetAr;
  if (h > 1.0) {
    h = 1.0;
    w = h * targetAr;
  }
  let x = Math.max(0, Math.min(1 - w, cropState.box.x));
  let y = Math.max(0, Math.min(1 - h, cropState.box.y));

  cropState.box = { x, y, w, h };
  drawCropCanvas();
}

function resetCropState() {
  cropState.ratio = 'free';
  cropState.box = { x: 0, y: 0, w: 1, h: 1 };
  document.querySelectorAll('.cropRatioBtn').forEach(b => {
    b.classList.toggle('active', b.dataset.ratio === 'free');
  });
  drawCropCanvas();
}

async function applyCropChanges() {
  const clip = S.clips.find(c => c.id === cropState.clipId);
  if (!clip) return;

  pushUndoState();

  const b = cropState.box;
  let isFull = (b.x <= 0.001 && b.y <= 0.001 && b.w >= 0.999 && b.h >= 0.999);

  const cropX = isFull ? 0.0 : b.x;
  const cropY = isFull ? 0.0 : b.y;
  const cropW = isFull ? 0.0 : b.w;
  const cropH = isFull ? 0.0 : b.h;

  clip.crop_x = cropX;
  clip.crop_y = cropY;
  clip.crop_w = cropW;
  clip.crop_h = cropH;

  await patchClip(clip.id, { crop_x: cropX, crop_y: cropY, crop_w: cropW, crop_h: cropH });

  closeModal('cropModal');
  toast('Crop applied ✓');
  updateSmoothFades();
}

function initCropCanvasEvents() {
  const canvas = document.getElementById('cropCanvas');
  if (!canvas || cropState.eventsBound) return;
  cropState.eventsBound = true;

  function getCanvasXY(e) {
    const rect = canvas.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: (clientX - rect.left) / rect.width,
      y: (clientY - rect.top) / rect.height
    };
  }

  function getHandleUnderMouse(pos) {
    const b = cropState.box;
    const tol = 0.05;
    const bx1 = b.x + b.w, by1 = b.y + b.h;

    if (Math.abs(pos.x - b.x) < tol && Math.abs(pos.y - b.y) < tol) return 'nw';
    if (Math.abs(pos.x - bx1) < tol && Math.abs(pos.y - b.y) < tol) return 'ne';
    if (Math.abs(pos.x - bx1) < tol && Math.abs(pos.y - by1) < tol) return 'se';
    if (Math.abs(pos.x - b.x) < tol && Math.abs(pos.y - by1) < tol) return 'sw';

    if (Math.abs(pos.y - b.y) < tol && pos.x >= b.x && pos.x <= bx1) return 'n';
    if (Math.abs(pos.x - bx1) < tol && pos.y >= b.y && pos.y <= by1) return 'e';
    if (Math.abs(pos.y - by1) < tol && pos.x >= b.x && pos.x <= bx1) return 's';
    if (Math.abs(pos.x - b.x) < tol && pos.y >= b.y && pos.y <= by1) return 'w';

    if (pos.x >= b.x && pos.x <= bx1 && pos.y >= b.y && pos.y <= by1) return 'move';
    return null;
  }

  function onPointerDown(e) {
    const pos = getCanvasXY(e);
    const handle = getHandleUnderMouse(pos);
    if (!handle) return;
    cropState.dragging = true;
    cropState.dragType = handle;
    cropState.dragStart = pos;
    cropState.startBox = { ...cropState.box };
  }

  function onPointerMove(e) {
    const pos = getCanvasXY(e);
    if (!cropState.dragging) {
      const h = getHandleUnderMouse(pos);
      const cursors = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', move: 'move' };
      canvas.style.cursor = h ? cursors[h] : 'crosshair';
      return;
    }

    const dx = pos.x - cropState.dragStart.x;
    const dy = pos.y - cropState.dragStart.y;
    const sb = cropState.startBox;
    let nb = { ...sb };

    if (cropState.dragType === 'move') {
      nb.x = Math.max(0, Math.min(1 - sb.w, sb.x + dx));
      nb.y = Math.max(0, Math.min(1 - sb.h, sb.y + dy));
    } else {
      if (cropState.dragType.includes('e')) nb.w = Math.max(0.1, Math.min(1 - sb.x, sb.w + dx));
      if (cropState.dragType.includes('s')) nb.h = Math.max(0.1, Math.min(1 - sb.y, sb.h + dy));
      if (cropState.dragType.includes('w')) {
        const nw = Math.max(0.1, sb.w - dx);
        nb.x = sb.x + (sb.w - nw);
        nb.w = nw;
      }
      if (cropState.dragType.includes('n')) {
        const nh = Math.max(0.1, sb.h - dy);
        nb.y = sb.y + (sb.h - nh);
        nb.h = nh;
      }
    }

    if (cropState.ratio !== 'free') {
      const parts = cropState.ratio.split(':').map(Number);
      const targetAr = parts[0] / parts[1];
      nb.h = nb.w / targetAr;
    }

    cropState.box = nb;
    drawCropCanvas();
  }

  function onPointerUp() {
    cropState.dragging = false;
  }

  canvas.addEventListener('mousedown', onPointerDown);
  canvas.addEventListener('mousemove', onPointerMove);
  canvas.addEventListener('mouseup', onPointerUp);
  canvas.addEventListener('mouseleave', onPointerUp);
  canvas.addEventListener('touchstart', e => { e.preventDefault(); onPointerDown(e); }, { passive: false });
  canvas.addEventListener('touchmove', e => { e.preventDefault(); onPointerMove(e); }, { passive: false });
  canvas.addEventListener('touchend', e => { e.preventDefault(); onPointerUp(); }, { passive: false });
}

function drawCropCanvas() {
  const canvas = document.getElementById('cropCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  if (video.videoWidth && video.videoHeight) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
  } else {
    canvas.width = 1280;
    canvas.height = 720;
  }

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.save();
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.restore();

  const b = cropState.box;
  const bx = b.x * canvas.width;
  const by = b.y * canvas.height;
  const bw = b.w * canvas.width;
  const bh = b.h * canvas.height;

  ctx.save();
  ctx.beginPath();
  ctx.rect(bx, by, bw, bh);
  ctx.clip();
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = '#6366f1';
  ctx.lineWidth = 3;
  ctx.strokeRect(bx, by, bw, bh);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(bx + bw / 3, by); ctx.lineTo(bx + bw / 3, by + bh);
  ctx.moveTo(bx + (bw * 2) / 3, by); ctx.lineTo(bx + (bw * 2) / 3, by + bh);
  ctx.moveTo(bx, by + bh / 3); ctx.lineTo(bx + bw, by + bh / 3);
  ctx.moveTo(bx, by + (bh * 2) / 3); ctx.lineTo(bx + bw, by + (bh * 2) / 3);
  ctx.stroke();

  const handleSize = 12;
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#6366f1';
  ctx.lineWidth = 2;

  const handles = [
    { x: bx, y: by }, { x: bx + bw, y: by }, { x: bx + bw, y: by + bh }, { x: bx, y: by + bh },
    { x: bx + bw / 2, y: by }, { x: bx + bw, y: by + bh / 2 }, { x: bx + bw / 2, y: by + bh }, { x: bx, y: by + bh / 2 }
  ];

  handles.forEach(h => {
    ctx.fillRect(h.x - handleSize / 2, h.y - handleSize / 2, handleSize, handleSize);
    ctx.strokeRect(h.x - handleSize / 2, h.y - handleSize / 2, handleSize, handleSize);
  });

  ctx.restore();
}

/* ── Jobs Panel ── */
async function renderJobsPanel() {
  const body = document.getElementById('lpBody');
  body.innerHTML = '<div style="color:var(--text3);font-size:11px;padding:4px">Export history</div>';
  try {
    const jobs = await api('/api/video-editor/jobs');
    if (!jobs.length) {
      body.innerHTML += '<div style="color:var(--text3);font-size:12px;text-align:center;padding:20px">No exports yet</div>';
      return;
    }
    [...jobs].reverse().forEach(j => {
      const el = document.createElement('div');
      el.className = 'jobItem'; el.style.marginBottom='8px';
      const sizeMB = j.file_size_bytes ? (j.file_size_bytes/1024/1024).toFixed(1)+'MB' : '';
      el.innerHTML = `
        <div class="jobTop">
          <div class="jobTitle">${escHtml(j.project_title||'Export')} · ${j.resolution}</div>
          <span class="badge ${j.status}">${j.status}</span>
        </div>
        <div class="jobMeta">${j.quality_tier} · ${sizeMB} · ${fmtDur(j.duration_seconds||0)}</div>
        ${j.status==='processing'?`
          <div style="margin-top:8px;background:rgba(0,0,0,0.35);padding:8px 10px;border-radius:6px;border:1px solid rgba(168,85,247,0.3)">
            <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text);margin-bottom:6px;font-weight:600">
              <span>Encoding stream...</span>
              <span style="color:var(--purple);font-weight:800;font-size:12px">${j.progress_pct || 0}%</span>
            </div>
            <div class="jobProgress" style="height:10px;background:rgba(255,255,255,0.12);border-radius:5px;overflow:hidden;border:1px solid rgba(255,255,255,0.08)">
              <div class="jobProgressBar" style="width:${j.progress_pct||0}%;height:100%;background:linear-gradient(90deg, #a855f7, #ec4899, #3b82f6);box-shadow:0 0 10px rgba(168,85,247,0.8);transition:width 0.3s ease"></div>
            </div>
          </div>
        `:''}
        <div class="jobActions" style="margin-top:8px;display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          ${j.status==='processing'?`<button class="mBtn" style="padding:3px 8px;font-size:10px;background:rgba(239,68,68,0.15);color:var(--red);border:1px solid rgba(239,68,68,0.3)" onclick="cancelJob('${j.id}')">⏹ Stop Export</button>`:''}
          ${j.status==='done'?`<a class="jobDl" href="/api/video-editor/download/${j.id}">⬇ Download</a>`:''}
          ${j.status!=='processing'?`<button class="mBtn" style="padding:3px 8px;font-size:10px;background:rgba(255,255,255,0.05);color:var(--text3);border:1px solid rgba(255,255,255,0.1)" onclick="deleteJobItem('${j.id}')">🗑 Delete</button>`:''}
        </div>
        ${j.status==='failed'?`<div style="font-size:11px;color:var(--red);margin-top:4px">${escHtml(j.error||'Failed')}</div>`:''}`;
      body.appendChild(el);
    });
  } catch(e) { body.innerHTML += `<div style="color:var(--red);font-size:12px">${e.message}</div>`; }
}

async function cancelJob(jobId) {
  try {
    await api(`/api/video-editor/jobs/${jobId}/cancel`, 'POST');
    toast('Export stopped');
    renderJobsPanel();
  } catch(e) { toast(e.message, true); }
}

async function deleteJobItem(jobId) {
  try {
    await api(`/api/video-editor/jobs/${jobId}`, 'DELETE');
    toast('Export deleted');
    renderJobsPanel();
  } catch(e) { toast(e.message, true); }
}


/* ── Keyboard panel ── */
function renderKbPanel() {
  const body = document.getElementById('lpBody');
  const shortcuts = [
    ['Space',        'Play / Pause'],
    ['←  →',         'Step frame'],
    ['J / L',        'Step -5s / +5s'],
    ['Delete',       'Delete selected clip'],
    ['⌘Z / ⌘⇧Z',    'Undo / Redo'],
    ['⌘S',           'Save project'],
    ['E',            'Open Export'],
    ['F',            'Fullscreen preview'],
    ['Scroll',       'Scroll timeline'],
    ['Ctrl+Scroll',  'Zoom timeline'],
    ['Drag clip',    'Move clip on timeline'],
    ['Drag edge',    'Trim clip'],
    ['Right-click',  'Context menu'],
  ];
  body.innerHTML = shortcuts.map(([k,d]) =>
    `<div class="kbRow"><span>${escHtml(d)}</span><span class="kbKey">${escHtml(k)}</span></div>`
  ).join('');
}

/* ─────────────────────────────────────────────────────────────────────────────
   VIDEO UPLOAD
───────────────────────────────────────────────────────────────────────────── */
document.getElementById('videoFileInput').addEventListener('change', e => {
  handleVideoFiles(e.target.files);
  e.target.value = '';
});

async function handleVideoFiles(files) {
  if (!files || !files.length || !S.projectId) return;
  const fileArray = Array.from(files);
  showUpload(`Uploading ${fileArray.length} file${fileArray.length > 1 ? 's' : ''}…`);
  try {
    for (const file of fileArray) {
      const isAudio = file.type.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(file.name);
      if (isAudio) {
        const fd = new FormData();
        fd.append('file', file);
        const entry = await api('/api/video-editor/audio-library', 'POST', fd);
        S.audioLib.push(entry);
        const track = await api(`/api/video-editor/projects/${S.projectId}/timeline-audio`, 'POST', {
          audio_library_id: entry.id,
          timeline_start: S.playheadSec,
          trim_start: 0,
          trim_end: entry.duration_seconds || 0,
          volume_percent: 100,
          fade_in: 0,
          fade_out: 0,
        });
        S.audioTracks.push(track);
        toast(`Added audio: ${file.name}`);
      } else {
        const fd = new FormData();
        fd.append('file', file);
        const clip = await api(`/api/video-editor/projects/${S.projectId}/clips`, 'POST', fd);
        S.clips.push(clip);
        toast(`Added clip: ${file.name}`);
      }
    }
    recalcDuration();
    renderTimeline();
    renderMediaPanel();
    renderAudioPanel();
    renderRuler();
  } catch (e) {
    toast(e.message, true);
  } finally {
    hideUpload();
  }
}

/* ─────────────────────────────────────────────────────────────────────────────
   AUDIO UPLOAD & LIBRARY
───────────────────────────────────────────────────────────────────────────── */
document.getElementById('audioFileInput').addEventListener('change', e => {
  handleVideoFiles(e.target.files);
  e.target.value = '';
});

async function loadAudioLibrary() {
  try {
    S.audioLib = await api('/api/video-editor/audio-library');
  } catch(_) {}
}

async function deleteAudioFromLib(id) {
  try {
    await api(`/api/video-editor/audio-library/${id}`, 'DELETE');
    S.audioLib = S.audioLib.filter(e => e.id !== id);
    renderAudioPanel();
    toast('Audio deleted');
  } catch(e) { toast(e.message, true); }
}

/* ─────────────────────────────────────────────────────────────────────────────
   TIMELINE AUDIO
───────────────────────────────────────────────────────────────────────────── */
async function addAudioToTimeline(audioLibraryId) {
  try {
    pushUndoState();
    const entry = S.audioLib.find(e => e.id === audioLibraryId);
    const track = await api(`/api/video-editor/projects/${S.projectId}/timeline-audio`, 'POST', {
      audio_library_id: audioLibraryId,
      timeline_start:   S.playheadSec,
      trim_start:       0,
      trim_end:         entry?.duration_seconds || 0,
      volume_percent:   100,
      fade_in:          0,
      fade_out:         0,
    });
    S.audioTracks.push(track);
    renderTimeline();
    toast(`Audio track added`);
  } catch(e) { toast(e.message, true); }
}

/* ─────────────────────────────────────────────────────────────────────────────
   CLIP MANAGEMENT
───────────────────────────────────────────────────────────────────────────── */
function addClipToTimeline(clip) {
  // Already on timeline (clips are per-project); just scroll to it
  const el = document.querySelector(`.clipBlock[data-id="${clip.id}"]`);
  if (el) { el.scrollIntoView({ block:'nearest', inline:'center' }); selectItem(clip.id, 'clip'); }
}

async function deleteClip(clipId) {
  try {
    pushUndoState();
    const savedPlayhead = S.playheadSec;
    await api(`/api/video-editor/projects/${S.projectId}/clips/${clipId}`, 'DELETE');
    S.clips = S.clips.filter(c => c.id !== clipId);
    if (S.selectedId === clipId) clearSelection();
    recalcDuration();
    renderTimeline();
    renderMediaPanel();
    renderRuler();
    setPlayhead(Math.min(savedPlayhead, S.totalDur));
    toast('Clip deleted');
  } catch(e) { toast(e.message, true); }
}

async function patchClip(clipId, data) {
  try {
    const updated = await api(`/api/video-editor/projects/${S.projectId}/clips/${clipId}`, 'PATCH', data);
    const idx = S.clips.findIndex(c => c.id === clipId);
    if (idx >= 0) S.clips[idx] = { ...S.clips[idx], ...updated };
    recalcDuration();
    renderTimeline();
    updateUndoRedoUI();
    return updated;
  } catch(e) { toast(e.message, true); }
}

async function patchAudioTrack(trackId, data) {
  try {
    const updated = await api(`/api/video-editor/projects/${S.projectId}/timeline-audio/${trackId}`, 'PATCH', data);
    const idx = S.audioTracks.findIndex(t => t.id === trackId);
    if (idx >= 0) S.audioTracks[idx] = { ...S.audioTracks[idx], ...updated };
    renderTimeline();
    updateUndoRedoUI();
    return updated;
  } catch(e) { toast(e.message, true); }
}

async function deleteAudioTrack(trackId) {
  try {
    pushUndoState();
    await api(`/api/video-editor/projects/${S.projectId}/timeline-audio/${trackId}`, 'DELETE');
    S.audioTracks = S.audioTracks.filter(t => t.id !== trackId);
    if (S.selectedId === trackId) clearSelection();
    renderTimeline();
    toast('Audio track removed');
  } catch(e) { toast(e.message, true); }
}

/* ─────────────────────────────────────────────────────────────────────────────
   SELECTION & PROPERTIES PANEL
───────────────────────────────────────────────────────────────────────────── */
function selectItem(id, type) {
  S.selectedId   = id;
  S.selectedType = type;
  document.querySelectorAll('.clipBlock, .audioBlock').forEach(el => el.classList.remove('selected'));
  const el = document.querySelector(`[data-id="${id}"]`);
  if (el) el.classList.add('selected');
  renderPropertiesPanel();
  renderAnimationsPanel();
}

function clearSelection() {
  S.selectedId   = null;
  S.selectedType = null;
  document.querySelectorAll('.clipBlock, .audioBlock').forEach(el => el.classList.remove('selected'));
  renderPropertiesPanel();
  renderAnimationsPanel();
}

function renderPropertiesPanel() {
  const body  = document.getElementById('rpBody');
  const title = document.getElementById('rpTitle');

  if (!S.selectedId) {
    title.textContent = 'Properties';
    body.innerHTML = `
      <div id="noSelection">
        <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        <p>Select a clip on the timeline<br/>to edit its properties</p>
      </div>`;
    return;
  }

  if (S.selectedType === 'clip') {
    const clip = S.clips.find(c => c.id === S.selectedId);
    if (!clip) return;
    title.textContent = 'Clip Properties';
    renderClipProperties(body, clip);
  } else if (S.selectedType === 'audio') {
    const track = S.audioTracks.find(t => t.id === S.selectedId);
    if (!track) return;
    title.textContent = 'Audio Track';
    renderAudioProperties(body, track);
  }
}

function renderClipProperties(body, clip) {
  const eff_dur = (clip.trim_end||0) - (clip.trim_start||0);
  body.innerHTML = `
    <div class="propSection">
      <h4>Source</h4>
      <div class="propRow"><span class="propLabel">File</span><span style="color:var(--text3);font-size:11px;overflow:hidden;text-overflow:ellipsis;max-width:140px" title="${escHtml(clip.filename)}">${escHtml(clip.filename||'')}</span></div>
      <div class="propRow"><span class="propLabel">Resolution</span><span style="color:var(--text3);font-size:11px">${clip.width||0}×${clip.height||0}</span></div>
      <div class="propRow"><span class="propLabel">FPS</span><span style="color:var(--text3);font-size:11px">${(clip.fps||0).toFixed(2)}</span></div>
      <div class="propRow"><span class="propLabel">Duration</span><span style="color:var(--text3);font-size:11px">${fmtDur(clip.duration_seconds||0)}</span></div>
    </div>
    <div class="propSection">
      <h4>Trim</h4>
      <div class="propSliderRow">
        <div class="sliderMeta"><span>Start</span><span id="trimStartVal">${(clip.trim_start||0).toFixed(2)}s</span></div>
        <input class="propSlider" id="trimStart" type="range" min="0" max="${clip.duration_seconds||0}" step="0.01" value="${clip.trim_start||0}" />
      </div>
      <div class="propSliderRow">
        <div class="sliderMeta"><span>End</span><span id="trimEndVal">${(clip.trim_end||clip.duration_seconds||0).toFixed(2)}s</span></div>
        <input class="propSlider" id="trimEnd" type="range" min="0" max="${clip.duration_seconds||0}" step="0.01" value="${clip.trim_end||clip.duration_seconds||0}" />
      </div>
      <div class="propRow"><span class="propLabel">Effective</span><span style="color:var(--text3);font-size:11px">${fmtDur(eff_dur)}</span></div>
    </div>
    <div class="propSection">
      <h4>Transform</h4>
      <div class="propRow">
        <span class="propLabel">Rotation</span>
        <select class="propInput" id="propRotation" style="width:90px">
          ${[0,90,180,270].map(v=>`<option value="${v}" ${clip.rotation===v?'selected':''}>${v}°</option>`).join('')}
        </select>
      </div>
      <div class="propSliderRow">
        <div class="sliderMeta"><span>Opacity</span><span id="opacityVal">${Math.round((clip.opacity||1)*100)}%</span></div>
        <input class="propSlider" id="propOpacity" type="range" min="0" max="100" step="1" value="${Math.round((clip.opacity||1)*100)}" />
      </div>
      <div class="propSliderRow">
        <div class="sliderMeta"><span>Speed</span><span id="speedVal">${(clip.speed||1).toFixed(2)}×</span></div>
        <input class="propSlider" id="propSpeed" type="range" min="10" max="400" step="1" value="${Math.round((clip.speed||1)*100)}" />
      </div>
      <div class="propSliderRow">
        <div class="sliderMeta"><span>Volume</span><span id="clipVolVal">${clip.volume||100}%</span></div>
        <input class="propSlider" id="propClipVol" type="range" min="0" max="200" step="1" value="${clip.volume||100}" />
      </div>
    </div>
    <div class="propSection">
      <h4>Zoom Effect</h4>
      <select class="propInput" id="propZoom">
        <option value="none"    ${clip.zoom_effect==='none'?'selected':''}>None</option>
        <option value="zoom_in" ${clip.zoom_effect==='zoom_in'?'selected':''}>Zoom In (Ken Burns)</option>
        <option value="zoom_out"${clip.zoom_effect==='zoom_out'?'selected':''}>Zoom Out</option>
      </select>
    </div>
    <div class="propSection">
      <h4>Style Preset</h4>
      <select class="propInput" id="propStyle">
        <option value="none"           ${clip.style_preset==='none'?'selected':''}>None</option>
        <option value="black_and_white"${clip.style_preset==='black_and_white'?'selected':''}>Black &amp; White</option>
        <option value="warm_cinematic" ${clip.style_preset==='warm_cinematic'?'selected':''}>Warm Cinematic</option>
        <option value="high_contrast"  ${clip.style_preset==='high_contrast'?'selected':''}>High Contrast</option>
      </select>
    </div>
    <button style="width:100%;padding:7px;border-radius:var(--radius2);background:var(--surface3);color:var(--red);font-weight:500;font-size:12px;cursor:pointer;margin-top:8px;transition:var(--trans)" onclick="deleteClip('${clip.id}')">Delete Clip</button>`;

  let clipDebounceTimer = null;
  function autoApplyClipProps() {
    const tsVal  = +document.getElementById('trimStart').value;
    const teVal  = +document.getElementById('trimEnd').value;
    const rotVal = +document.getElementById('propRotation').value;
    const opVal  = document.getElementById('propOpacity').value / 100;
    const spVal  = document.getElementById('propSpeed').value / 100;
    const volVal = +document.getElementById('propClipVol').value;
    const zmVal  = document.getElementById('propZoom').value;
    const stVal  = document.getElementById('propStyle').value;

    // Instant local update
    clip.trim_start   = tsVal;
    clip.trim_end     = teVal;
    clip.rotation     = rotVal;
    clip.opacity      = opVal;
    clip.speed        = spVal;
    clip.volume       = volVal;
    clip.zoom_effect  = zmVal;
    clip.style_preset = stVal;

    const activeInState = S.clips.find(c => c.id === clip.id);
    if (activeInState) {
      activeInState.trim_start   = tsVal;
      activeInState.trim_end     = teVal;
      activeInState.rotation     = rotVal;
      activeInState.opacity      = opVal;
      activeInState.speed        = spVal;
      activeInState.volume       = volVal;
      activeInState.zoom_effect  = zmVal;
      activeInState.style_preset = stVal;
    }

    recalcDuration();
    renderTimeline();
    updateSmoothFades();

    clearTimeout(clipDebounceTimer);
    clipDebounceTimer = setTimeout(async () => {
      await patchClip(clip.id, {
        trim_start:   tsVal,
        trim_end:     teVal,
        rotation:     rotVal,
        opacity:      opVal,
        speed:        spVal,
        volume:       volVal,
        zoom_effect:  zmVal,
        style_preset: stVal,
      });
    }, 200);
  }

  // live slider feedback & auto apply
  const ts = document.getElementById('trimStart');
  const te = document.getElementById('trimEnd');
  ts.oninput = () => {
    document.getElementById('trimStartVal').textContent = (+ts.value).toFixed(2)+'s';
    video.currentTime = +ts.value;
    autoApplyClipProps();
  };
  te.oninput = () => {
    document.getElementById('trimEndVal').textContent = (+te.value).toFixed(2)+'s';
    video.currentTime = +te.value - 0.05;
    autoApplyClipProps();
  };
  document.getElementById('propOpacity').oninput = e => {
    document.getElementById('opacityVal').textContent = e.target.value+'%';
    autoApplyClipProps();
  };
  document.getElementById('propSpeed').oninput = e => {
    document.getElementById('speedVal').textContent = (e.target.value/100).toFixed(2)+'×';
    autoApplyClipProps();
  };
  document.getElementById('propClipVol').oninput = e => {
    document.getElementById('clipVolVal').textContent = e.target.value+'%';
    video.volume = (document.getElementById('volSlider').value/100) * (e.target.value/100);
    autoApplyClipProps();
  };
  document.getElementById('propRotation').onchange = () => autoApplyClipProps();
  document.getElementById('propZoom').onchange     = () => autoApplyClipProps();
  document.getElementById('propStyle').onchange    = () => autoApplyClipProps();

  body.querySelectorAll('input, select').forEach(input => {
    input.addEventListener('focus', () => pushUndoState(), { once: true });
    input.addEventListener('pointerdown', () => pushUndoState(), { once: true });
  });
}

function renderAudioProperties(body, track) {
  const libEntry  = S.audioLib.find(e => e.id === track.audio_library_id);
  const maxDur    = libEntry?.duration_seconds || track.trim_end || 60;
  const trimStart = track.trim_start || 0;
  const trimEnd   = (track.trim_end && track.trim_end > 0) ? track.trim_end : maxDur;

  body.innerHTML = `
    <div class="propSection">
      <h4>Audio Track</h4>
      <div class="propRow"><span class="propLabel">Name</span><span style="color:var(--text3);font-size:11px;overflow:hidden;text-overflow:ellipsis;max-width:140px">${escHtml(track.display_name||'')}</span></div>
      <div class="propRow"><span class="propLabel">Total</span><span style="color:var(--text3);font-size:11px">${maxDur.toFixed(2)}s</span></div>
    </div>
    <div class="propSection">
      <h4>Timeline Position</h4>
      <div class="propSliderRow">
        <div class="sliderMeta"><span>Start</span><span id="atStartVal">${(track.timeline_start||0).toFixed(2)}s</span></div>
        <input class="propSlider" id="atStart" type="range" min="0" max="${Math.max(S.totalDur||60,60)}" step="0.1" value="${track.timeline_start||0}" />
      </div>
    </div>
    <div class="propSection">
      <h4>Trim</h4>
      <div class="propSliderRow">
        <div class="sliderMeta"><span>Trim Start</span><span id="atTrimStartVal">${trimStart.toFixed(2)}s</span></div>
        <input class="propSlider" id="atTrimStart" type="range" min="0" max="${maxDur}" step="0.01" value="${trimStart}" />
      </div>
      <div class="propSliderRow">
        <div class="sliderMeta"><span>Trim End</span><span id="atTrimEndVal">${trimEnd.toFixed(2)}s</span></div>
        <input class="propSlider" id="atTrimEnd" type="range" min="0" max="${maxDur}" step="0.01" value="${trimEnd}" />
      </div>
      <div style="font-size:11px;color:var(--text3);margin-top:4px">
        Duration: <b id="atDurVal" style="color:var(--accent)">${(trimEnd - trimStart).toFixed(2)}s</b>
      </div>
    </div>
    <div class="propSection">
      <h4>Audio</h4>
      <div class="propSliderRow">
        <div class="sliderMeta"><span>Volume</span><span id="atVolVal">${track.volume_percent||100}%</span></div>
        <input class="propSlider" id="atVol" type="range" min="0" max="200" step="1" value="${track.volume_percent||100}" />
      </div>
      <div class="propSliderRow">
        <div class="sliderMeta"><span>Fade In</span><span id="atFiVal">${(track.fade_in||0).toFixed(1)}s</span></div>
        <input class="propSlider" id="atFi" type="range" min="0" max="10" step="0.1" value="${track.fade_in||0}" />
      </div>
      <div class="propSliderRow">
        <div class="sliderMeta"><span>Fade Out</span><span id="atFoVal">${(track.fade_out||0).toFixed(1)}s</span></div>
        <input class="propSlider" id="atFo" type="range" min="0" max="10" step="0.1" value="${track.fade_out||0}" />
      </div>
    </div>
    <button style="width:100%;padding:7px;border-radius:var(--radius2);background:var(--surface3);color:var(--red);font-weight:500;font-size:12px;cursor:pointer;margin-top:8px;transition:var(--trans)" onclick="deleteAudioTrack('${track.id}')">Remove Track</button>`;

  const atTrimStart = document.getElementById('atTrimStart');
  const atTrimEnd   = document.getElementById('atTrimEnd');

  function refreshDur() {
    const d = Math.max(0, +atTrimEnd.value - +atTrimStart.value);
    document.getElementById('atDurVal').textContent = d.toFixed(2) + 's';
  }

  let audioDebounceTimer = null;
  function autoApplyAudioProps() {
    const startVal = +document.getElementById('atStart').value;
    const tsVal    = +atTrimStart.value;
    const teVal    = +atTrimEnd.value;
    const volVal   = +document.getElementById('atVol').value;
    const fiVal    = +document.getElementById('atFi').value;
    const foVal    = +document.getElementById('atFo').value;

    track.timeline_start = startVal;
    track.trim_start     = tsVal;
    track.trim_end       = teVal;
    track.volume_percent = volVal;
    track.fade_in        = fiVal;
    track.fade_out       = foVal;

    const activeInState = S.audioTracks.find(t => t.id === track.id);
    if (activeInState) {
      activeInState.timeline_start = startVal;
      activeInState.trim_start     = tsVal;
      activeInState.trim_end       = teVal;
      activeInState.volume_percent = volVal;
      activeInState.fade_in        = fiVal;
      activeInState.fade_out       = foVal;
    }

    renderTimeline();
    syncAudioPlayers();

    clearTimeout(audioDebounceTimer);
    audioDebounceTimer = setTimeout(async () => {
      await patchAudioTrack(track.id, {
        timeline_start: startVal,
        trim_start:     tsVal,
        trim_end:       teVal,
        volume_percent: volVal,
        fade_in:        fiVal,
        fade_out:       foVal,
      });
    }, 200);
  }

  document.getElementById('atStart').oninput = e => {
    document.getElementById('atStartVal').textContent = (+e.target.value).toFixed(2) + 's';
    autoApplyAudioProps();
  };

  atTrimStart.oninput = () => {
    let v = +atTrimStart.value;
    if (v >= +atTrimEnd.value - 0.1) { v = Math.max(0, +atTrimEnd.value - 0.1); atTrimStart.value = v; }
    document.getElementById('atTrimStartVal').textContent = v.toFixed(2) + 's';
    refreshDur();
    autoApplyAudioProps();
  };
  atTrimEnd.oninput = () => {
    let v = +atTrimEnd.value;
    if (v <= +atTrimStart.value + 0.1) { v = Math.min(maxDur, +atTrimStart.value + 0.1); atTrimEnd.value = v; }
    document.getElementById('atTrimEndVal').textContent = v.toFixed(2) + 's';
    refreshDur();
    autoApplyAudioProps();
  };
  document.getElementById('atVol').oninput = e => {
    document.getElementById('atVolVal').textContent = e.target.value + '%';
    autoApplyAudioProps();
  };
  document.getElementById('atFi').oninput = e => {
    document.getElementById('atFiVal').textContent = (+e.target.value).toFixed(1) + 's';
    autoApplyAudioProps();
  };
  document.getElementById('atFo').oninput = e => {
    document.getElementById('atFoVal').textContent = (+e.target.value).toFixed(1) + 's';
    autoApplyAudioProps();
  };

  body.querySelectorAll('input').forEach(input => {
    input.addEventListener('focus', () => pushUndoState(), { once: true });
    input.addEventListener('pointerdown', () => pushUndoState(), { once: true });
  });
}

/* ─────────────────────────────────────────────────────────────────────────────
   QUICK-APPLY EFFECTS FROM PANEL
───────────────────────────────────────────────────────────────────────────── */
async function applyZoom(val) {
  if (!S.selectedId || S.selectedType !== 'clip') { toast('Select a clip first', true); return; }
  await patchClip(S.selectedId, { zoom_effect: val });
  toast(`Zoom: ${val}`);
  const clip = S.clips.find(c => c.id === S.selectedId);
  if (clip) renderClipProperties(document.getElementById('rpBody'), clip);
}
async function applyStyle(val) {
  if (!S.selectedId || S.selectedType !== 'clip') { toast('Select a clip first', true); return; }
  await patchClip(S.selectedId, { style_preset: val });
  toast(`Style: ${val}`);
  const clip = S.clips.find(c => c.id === S.selectedId);
  if (clip) renderClipProperties(document.getElementById('rpBody'), clip);
}

/* ─────────────────────────────────────────────────────────────────────────────
   TIMELINE RENDERING
───────────────────────────────────────────────────────────────────────────── */
function recalcDuration() {
  let total = 0;
  S.clips.forEach(c => { total += (c.trim_end||c.duration_seconds||0) - (c.trim_start||0); });
  S.totalDur = Math.max(total, 10);
  const durEl = document.getElementById('duration');
  if (durEl) durEl.textContent = fmtDur(S.totalDur);
}

function secToPx(sec) { return sec * S.pxPerSec; }
function pxToSec(px)  { return px / S.pxPerSec; }

function renderTimeline() {
  renderVideoTrack();
  renderAudioTrack();
  renderCaptionTrack();
  updateTimelineWidth();
  updatePlayheadPos();
}

function updateTimelineWidth() {
  const minW = document.getElementById('timelineScroll').offsetWidth;
  const needed = secToPx(S.totalDur) + 200;
  document.getElementById('timelineCanvas').style.width = Math.max(minW, needed) + 'px';
  renderRuler();
}

function renderVideoTrack() {
  const body = document.getElementById('videoTrackBody');
  body.innerHTML = '';
  let cursor = 0;
  const sorted = [...S.clips].sort((a,b) => a.order - b.order);
  sorted.forEach(clip => {
    const effectiveDur = Math.max(0.1, (clip.trim_end||clip.duration_seconds||0) - (clip.trim_start||0));
    const w = secToPx(effectiveDur);
    const x = secToPx(cursor);

    const el = document.createElement('div');
    el.className = 'clipBlock' + (S.selectedId === clip.id ? ' selected' : '');
    el.dataset.id  = clip.id;
    el.dataset.type = 'clip';
    el.style.cssText = `left:${x}px; width:${w}px;`;

    const thumb = clip.thumbnail_url
      ? `<img class="cbThumb" src="${clip.thumbnail_url}" alt="" />`
      : '';
    el.innerHTML = `
      <div class="trimHandle left" data-id="${clip.id}" data-side="left"></div>
      ${thumb}
      <div class="cbLabel">${escHtml(clip.filename || 'Clip')}</div>
      <div class="trimHandle right" data-id="${clip.id}" data-side="right"></div>`;

    el.addEventListener('mousedown', e => onClipMousedown(e, clip.id, 'clip', cursor));
    el.addEventListener('click', e => { if (!e._wasDrag) selectItem(clip.id, 'clip'); });
    el.addEventListener('contextmenu', e => showCtxMenu(e, clip.id, 'clip'));

    body.appendChild(el);
    cursor += effectiveDur;
  });
}

function renderAudioTrack() {
  const body = document.getElementById('audioTrackBody');
  body.innerHTML = '';
  S.audioTracks.forEach(track => {
    const trimDur = (track.trim_end||0) - (track.trim_start||0);
    const w = secToPx(Math.max(0.5, trimDur));
    const x = secToPx(track.timeline_start||0);

    const el = document.createElement('div');
    el.className = 'audioBlock' + (S.selectedId === track.id ? ' selected' : '');
    el.dataset.id   = track.id;
    el.dataset.type = 'audio';
    el.style.cssText = `left:${x}px; width:${w}px;`;
    el.innerHTML = `
      <div class="trimHandle left" data-id="${track.id}" data-side="left"></div>
      <div class="abLabel">♪ ${escHtml(track.display_name||'Audio')}</div>
      <div class="trimHandle right" data-id="${track.id}" data-side="right"></div>`;

    el.addEventListener('mousedown', e => onClipMousedown(e, track.id, 'audio', track.timeline_start||0));
    el.addEventListener('click', e => { if (!e._wasDrag) selectItem(track.id, 'audio'); });
    el.addEventListener('contextmenu', e => showCtxMenu(e, track.id, 'audio'));

    body.appendChild(el);
  });
}

function renderCaptionTrack() {
  const body = document.getElementById('captionTrackBody');
  if (!body) return;
  body.innerHTML = '';
  (S.captions || []).forEach((c, idx) => {
    const dur = Math.max(0.5, c.end_sec - c.start_sec);
    const w = secToPx(dur);
    const x = secToPx(c.start_sec);

    const el = document.createElement('div');
    el.className = 'captionBlock' + (S.selectedId === c.id ? ' selected' : '');
    el.dataset.id = c.id;
    el.dataset.type = 'caption';
    el.style.cssText = `left:${x}px; width:${w}px;`;
    el.innerHTML = `<div class="capText">💬 ${escHtml(c.text)}</div>`;

    el.addEventListener('click', () => {
      openPanel('captions');
      renderCaptionsPanel();
    });

    body.appendChild(el);
  });
}

/* ─────────────────────────────────────────────────────────────────────────────
   RULER
───────────────────────────────────────────────────────────────────────────── */
function renderRuler() {
  const canvas  = document.getElementById('tlRulerCanvas');
  const scroll  = document.getElementById('timelineScroll');
  const tw      = Math.max(scroll.offsetWidth + 200, secToPx(S.totalDur) + 200);
  const rh      = 28;
  canvas.width  = tw;
  canvas.height = rh;
  const ctx     = canvas.getContext('2d');
  ctx.clearRect(0, 0, tw, rh);

  // Determine tick interval
  const minTickPx   = 60;
  const niceVals    = [0.5,1,2,5,10,15,30,60,120,300];
  let interval = niceVals.find(v => secToPx(v) >= minTickPx) || 60;

  ctx.fillStyle = '#555';
  ctx.font      = '10px Inter, system-ui, sans-serif';
  ctx.textBaseline = 'top';

  for (let t = 0; t <= S.totalDur + interval; t += interval) {
    const x = secToPx(t) + 72; // 72 = label width offset
    ctx.fillStyle = '#444';
    ctx.fillRect(x, 14, 1, 14);
    ctx.fillStyle = '#666';
    ctx.fillText(fmtDur(t), x + 3, 6);
  }

  // Half-interval minor ticks
  for (let t = interval/2; t <= S.totalDur + interval; t += interval) {
    const x = secToPx(t) + 72;
    ctx.fillStyle = '#333';
    ctx.fillRect(x, 18, 1, 10);
  }
}

/* ─────────────────────────────────────────────────────────────────────────────
   PLAYHEAD
───────────────────────────────────────────────────────────────────────────── */
function updatePlayheadPos() {
  const labelW = 72;
  const x = secToPx(S.playheadSec) + labelW;
  document.getElementById('playhead').style.transform = `translateX(${x}px)`;
}

function setPlayhead(sec) {
  S.playheadSec = Math.max(0, Math.min(sec, S.totalDur));
  updatePlayheadPos();
  syncVideoToPlayhead();
  updateTimecode();
}

/* ─────────────────────────────────────────────────────────────────────────────
   RULER CLICK → SEEK
───────────────────────────────────────────────────────────────────────────── */
document.getElementById('timelineCanvas').addEventListener('mousedown', e => {
  // Ignore clicks on clips/handles (they have their own drag logic)
  if (e.target.closest('.clipBlock, .audioBlock, .trimHandle')) return;

  const labelW = 72;
  const rect   = document.getElementById('timelineScroll').getBoundingClientRect();
  const scroll = document.getElementById('timelineScroll').scrollLeft;
  const x = e.clientX - rect.left + scroll - labelW;
  setPlayhead(pxToSec(x));
  // drag to scrub
  const onMove = e2 => {
    const x2 = e2.clientX - rect.left + document.getElementById('timelineScroll').scrollLeft - labelW;
    setPlayhead(pxToSec(x2));
  };
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', () => document.removeEventListener('mousemove', onMove), { once: true });
});

/* ─────────────────────────────────────────────────────────────────────────────
   CLIP DRAG (move) & TRIM
───────────────────────────────────────────────────────────────────────────── */
function onClipMousedown(e, id, type, startSec) {
  // Check if trim handle
  if (e.target.classList.contains('trimHandle')) {
    if (type === 'audio') {
      onAudioTrimStart(e, id, e.target.dataset.side);
    } else {
      onTrimStart(e, id, e.target.dataset.side);
    }
    return;
  }
  e.stopPropagation();
  const el      = document.querySelector(`[data-id="${id}"]`);
  if (!el) return;
  const trackEl = type === 'clip'
    ? document.getElementById('videoTrackBody')
    : document.getElementById('audioTrackBody');
  const startX  = e.clientX;
  const origSec = startSec;
  let dragged   = false;
  el.style.zIndex = '100';

  const onMove = e2 => {
    const dx   = e2.clientX - startX;
    if (Math.abs(dx) > 3) dragged = true;
    const newSec = Math.max(0, origSec + pxToSec(dx));
    el.style.left = secToPx(newSec) + 'px';
    checkSnap(newSec, id, type);
  };

  const onUp = async e2 => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup',   onUp);
    el.style.zIndex = '';
    document.getElementById('snapLine').style.display = 'none';
    if (!dragged) return;
    e2._wasDrag = true;
    e2.target._wasDrag = true;

    const rect2  = trackEl.getBoundingClientRect();
    const px     = el.getBoundingClientRect().left - rect2.left + trackEl.scrollLeft;
    const newSec = Math.max(0, pxToSec(px));

    if (type === 'clip') {
      await reorderClipsByPosition();
    } else {
      await patchAudioTrack(id, { timeline_start: newSec });
    }
  };

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup',   onUp);
}

async function reorderClipsByPosition() {
  const blocks = [...document.querySelectorAll('#videoTrackBody .clipBlock')];
  const ordered = blocks
    .map(b => {
      const rect = b.getBoundingClientRect();
      return { id: b.dataset.id, centerX: rect.left + rect.width / 2 };
    })
    .sort((a,b) => a.centerX - b.centerX);

  const orderedIds = ordered.map(o => o.id);
  try {
    const p = await api(`/api/video-editor/projects/${S.projectId}/clips/reorder`, 'PUT', orderedIds);
    if (p) {
      S.clips = [...(p.clips||[])].sort((a,b) => a.order - b.order);
      recalcDuration();
      renderTimeline();
      renderRuler();
      syncVideoToPlayhead();
      toast('Clips reordered ✓');
    }
  } catch(e) { toast(e.message, true); renderTimeline(); }
}

/* ─── Trim ─── */
function onTrimStart(e, clipId, side) {
  e.stopPropagation();
  const clip = S.clips.find(c => c.id === clipId);
  if (!clip) return;
  pushUndoState();
  const startX   = e.clientX;
  const origStart = clip.trim_start || 0;
  const origEnd   = clip.trim_end   || clip.duration_seconds || 0;
  const maxDur    = clip.duration_seconds || 0;

  const onMove = e2 => {
    const dx  = e2.clientX - startX;
    const ds  = pxToSec(dx);
    if (side === 'left') {
      clip.trim_start = Math.max(0, Math.min(origStart + ds, origEnd - 0.1));
    } else {
      clip.trim_end   = Math.max(origStart + 0.1, Math.min(origEnd + ds, maxDur));
    }
    recalcDuration();
    renderTimeline();
    updateTimecode();
  };

  const onUp = async () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup',   onUp);
    await patchClip(clipId, { trim_start: clip.trim_start, trim_end: clip.trim_end });
  };

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup',   onUp);
}

/* ─── Audio Trim ─── */
function onAudioTrimStart(e, trackId, side) {
  e.stopPropagation();
  const track = S.audioTracks.find(t => t.id === trackId);
  if (!track) return;
  pushUndoState();

  const libEntry          = S.audioLib.find(en => en.id === track.audio_library_id);
  const maxDur            = libEntry?.duration_seconds || track.trim_end || 60;
  const startX            = e.clientX;
  const origStart         = track.trim_start || 0;
  const origEnd           = (track.trim_end && track.trim_end > 0) ? track.trim_end : maxDur;
  const origTimelineStart = track.timeline_start || 0;   // ← capture so right-edge stays fixed

  const onMove = e2 => {
    const ds = pxToSec(e2.clientX - startX);
    if (side === 'left') {
      const newTrimStart = Math.max(0, Math.min(origStart + ds, origEnd - 0.1));
      const delta = newTrimStart - origStart;          // how much the start moved
      track.trim_start     = newTrimStart;
      // Shift timeline_start by same delta: left edge moves, right edge stays anchored
      track.timeline_start = Math.max(0, origTimelineStart + delta);
    } else {
      track.trim_end = Math.max(origStart + 0.1, Math.min(origEnd + ds, maxDur));
    }
    renderTimeline();
    updateTimecode();
  };

  const onUp = async () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    // Save trim_start, trim_end AND timeline_start (left-handle drag moves both)
    await patchAudioTrack(trackId, {
      trim_start:     track.trim_start,
      trim_end:       track.trim_end,
      timeline_start: track.timeline_start,
    });
    if (S.selectedId === trackId && S.selectedType === 'audio') {
      renderAudioProperties(document.getElementById('rpBody'), track);
    }
    renderTimeline();
  };

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

/* ─── Snap ─── */
function checkSnap(sec, excludeId, type) {
  const snapThreshold = pxToSec(8);
  const snapLine = document.getElementById('snapLine');
  let snapSec = null;

  // Snap to clip edges
  let cursor = 0;
  S.clips.filter(c => c.id !== excludeId).forEach(c => {
    const dur = (c.trim_end||c.duration_seconds||0) - (c.trim_start||0);
    if (Math.abs(sec - cursor) < snapThreshold) snapSec = cursor;
    cursor += dur;
    if (Math.abs(sec - cursor) < snapThreshold) snapSec = cursor;
  });

  if (snapSec !== null) {
    const labelW = 72;
    snapLine.style.display = 'block';
    snapLine.style.left = secToPx(snapSec) + labelW + 'px';
  } else {
    snapLine.style.display = 'none';
  }
}

/* ─────────────────────────────────────────────────────────────────────────────
   TIMELINE ZOOM
───────────────────────────────────────────────────────────────────────────── */
function zoomTimeline(dir) {
  const steps = [20, 40, 60, 80, 100, 120, 160, 200, 280, 400];
  let idx = steps.findIndex(s => s >= S.pxPerSec);
  if (idx < 0) idx = 4;
  idx = Math.max(0, Math.min(steps.length-1, idx + dir));
  S.pxPerSec = steps[idx];
  document.getElementById('zoomDisplay').textContent =
    S.pxPerSec >= 100 ? (S.pxPerSec/80).toFixed(1)+'×' : (S.pxPerSec/80).toFixed(2)+'×';
  renderTimeline();
  renderRuler();
}

// Mouse-wheel zoom on timeline
document.getElementById('timelineScroll').addEventListener('wheel', e => {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    zoomTimeline(e.deltaY < 0 ? 1 : -1);
  }
}, { passive: false });

/* ─────────────────────────────────────────────────────────────────────────────
   CONTEXT MENU
───────────────────────────────────────────────────────────────────────────── */
function showCtxMenu(e, id, type) {
  e.preventDefault();
  S.ctxTargetId   = id;
  S.ctxTargetType = type;
  const menu = document.getElementById('ctxMenu');
  menu.className = 'open';
  menu.style.left = e.clientX + 'px';
  menu.style.top  = e.clientY + 'px';
}

document.addEventListener('click', () => {
  document.getElementById('ctxMenu').className = '';
});

async function ctxDelete() {
  if (!S.ctxTargetId) return;
  if (S.ctxTargetType === 'clip') await deleteClip(S.ctxTargetId);
  else await deleteAudioTrack(S.ctxTargetId);
}

async function ctxDuplicate() {
  if (!S.ctxTargetId || S.ctxTargetType !== 'clip') return;
  const clip = S.clips.find(c => c.id === S.ctxTargetId);
  if (!clip) return;
  // Re-upload same source by duplicating project clip entry isn't trivially supported
  // by the current API, so we just notify the user
  toast('Duplicate: re-upload the clip from Media panel', false);
}

/* ─────────────────────────────────────────────────────────────────────────────
   UNDO / REDO SYSTEM
───────────────────────────────────────────────────────────────────────────── */
function pushUndoState() {
  S.undoStack.push({
    clips: JSON.parse(JSON.stringify(S.clips)),
    audioTracks: JSON.parse(JSON.stringify(S.audioTracks))
  });
  if (S.undoStack.length > 50) S.undoStack.shift();
  S.redoStack = [];
  updateUndoRedoUI();
}

function updateUndoRedoUI() {
  const uBtn = document.getElementById('undoBtn');
  const rBtn = document.getElementById('redoBtn');
  if (uBtn) uBtn.style.opacity = S.undoStack.length ? '1' : '0.35';
  if (rBtn) rBtn.style.opacity = S.redoStack.length ? '1' : '0.35';
}

async function undo() {
  if (!S.undoStack.length) {
    toast('Nothing to undo');
    return;
  }
  S.redoStack.push({
    clips: JSON.parse(JSON.stringify(S.clips)),
    audioTracks: JSON.parse(JSON.stringify(S.audioTracks))
  });
  const state = S.undoStack.pop();
  S.clips = JSON.parse(JSON.stringify(state.clips));
  S.audioTracks = JSON.parse(JSON.stringify(state.audioTracks));

  try {
    await api(`/api/video-editor/projects/${S.projectId}`, 'PATCH', {
      clips: S.clips,
      audio_tracks_on_timeline: S.audioTracks
    });
  } catch(e) {}

  recalcDuration();
  renderTimeline();
  renderMediaPanel();
  renderPropertiesPanel();
  renderAnimationsPanel();
  renderInpaintPanel();
  drawInpaintOverlay();
  updateSmoothFades();
  updateUndoRedoUI();
  toast('Undo ↶');
}

async function redo() {
  if (!S.redoStack.length) {
    toast('Nothing to redo');
    return;
  }
  S.undoStack.push({
    clips: JSON.parse(JSON.stringify(S.clips)),
    audioTracks: JSON.parse(JSON.stringify(S.audioTracks))
  });
  const state = S.redoStack.pop();
  S.clips = JSON.parse(JSON.stringify(state.clips));
  S.audioTracks = JSON.parse(JSON.stringify(state.audioTracks));

  try {
    await api(`/api/video-editor/projects/${S.projectId}`, 'PATCH', {
      clips: S.clips,
      audio_tracks_on_timeline: S.audioTracks
    });
  } catch(e) {}

  recalcDuration();
  renderTimeline();
  renderMediaPanel();
  renderPropertiesPanel();
  renderAnimationsPanel();
  renderInpaintPanel();
  drawInpaintOverlay();
  updateSmoothFades();
  updateUndoRedoUI();
  toast('Redo ↷');
}

async function triggerSplit() {
  const targetId = S.selectedId || S.ctxTargetId;
  const targetType = S.selectedType || S.ctxTargetType;
  if (!targetId) {
    toast("Select a clip or audio track to split");
    return;
  }
  pushUndoState();
  const savedPlayhead = S.playheadSec;

  if (targetType === 'clip') {
    const clipIndex = S.clips.findIndex(c => c.id === targetId);
    const clip = S.clips[clipIndex];
    if (!clip) return;

    let offset = 0;
    for (let i = 0; i < clipIndex; i++) {
      offset += (S.clips[i].trim_end || S.clips[i].duration_seconds || 0) - (S.clips[i].trim_start || 0);
    }
    const splitTime = (clip.trim_start || 0) + (S.playheadSec - offset);
    if (splitTime <= (clip.trim_start || 0) + 0.1 || splitTime >= (clip.trim_end || clip.duration_seconds) - 0.1) {
      toast("Playhead must be inside the clip to split");
      return;
    }
    try {
      await api(`/api/video-editor/projects/${S.projectId}/clips/${clip.id}/split`, 'POST', { split_time: splitTime });
      const p = await api(`/api/video-editor/projects/${S.projectId}`);
      S.clips = p.clips || [];
      recalcDuration();
      renderTimeline();
      setPlayhead(savedPlayhead);
      toast("Clip split at playhead");
    } catch(e) { toast(e.message, true); }
  } else if (targetType === 'audio') {
    const track = S.audioTracks.find(t => t.id === targetId);
    if (!track) return;

    const libEntry = S.audioLib.find(e => e.id === track.audio_library_id);
    if (!libEntry) return;

    const start = track.timeline_start || 0;
    const dur = (track.trim_end || libEntry.duration_seconds || 60) - (track.trim_start || 0);

    if (S.playheadSec <= start + 0.1 || S.playheadSec >= start + dur - 0.1) {
      toast("Playhead must be inside the audio track to split");
      return;
    }

    const splitTime = (track.trim_start || 0) + (S.playheadSec - start);
    try {
      await api(`/api/video-editor/projects/${S.projectId}/timeline-audio/${track.id}/split`, 'POST', { split_time: splitTime });
      const p = await api(`/api/video-editor/projects/${S.projectId}`);
      S.audioTracks = p.audio_tracks_on_timeline || [];
      renderTimeline();
      setPlayhead(savedPlayhead);
      toast("Audio split at playhead");
    } catch(e) { toast(e.message, true); }
  }
}

async function triggerDelete() {
  const targetId = S.selectedId || S.ctxTargetId;
  const targetType = S.selectedType || S.ctxTargetType;
  if (!targetId) return;
  if (targetType === 'clip') {
    await deleteClip(targetId);
  } else if (targetType === 'audio') {
    await deleteAudioTrack(targetId);
  }
}

async function ctxSplit() {
  if (S.ctxTargetId) {
    selectItem(S.ctxTargetId, S.ctxTargetType);
  }
  await triggerSplit();
}

/* ─────────────────────────────────────────────────────────────────────────────
   VIDEO PREVIEW & PLAYER
───────────────────────────────────────────────────────────────────────────── */
const video = document.getElementById('previewVideo');
const audioPlayers = {};

function syncAudioPlayers() {
  const t = S.playheadSec;
  for (const track of S.audioTracks) {
    const libEntry = S.audioLib.find(e => e.id === track.audio_library_id);
    if (!libEntry) continue;
    
    let node = audioPlayers[track.id];
    if (!node) {
      node = new Audio(`/data/video_editor/audio_library/${encodeURIComponent(libEntry.file_path.split('/').pop())}`);
      node.preload = 'auto';
      audioPlayers[track.id] = node;
    }
    
    const start = track.timeline_start || 0;
    const trimStart = track.trim_start || 0;
    const trimEnd = track.trim_end || libEntry.duration_seconds || 60;
    const dur = trimEnd - trimStart;
    const end = start + dur;
    
    if (t >= start && t < end) {
      const expectedTime = trimStart + (t - start);
      
      // Process Audio Fades
      let fadeMult = 1.0;
      const fi = track.fade_in || 0;
      const fo = track.fade_out || 0;
      if (fi > 0 && t < start + fi) fadeMult = (t - start) / fi;
      if (fo > 0 && t > end - fo) fadeMult = (end - t) / fo;
      fadeMult = Math.max(0, Math.min(1, fadeMult));
      
      // Master volume * track volume * fade
      const masterVol = Math.max(0, Math.min(1, (document.getElementById('volSlider')?.value || 100) / 100));
      const trackVol = Math.max(0, (track.volume_percent !== undefined ? track.volume_percent : 100) / 100);
      node.volume = Math.max(0, Math.min(1, masterVol * trackVol * fadeMult));
      
      if (S.playing) {
        if (node.paused) {
          node.currentTime = expectedTime;
          node.play().catch(()=>{});
        } else if (Math.abs(node.currentTime - expectedTime) > 0.5) {
          node.currentTime = expectedTime;
        }
      } else {
        if (!node.paused) node.pause();
        if (Math.abs(node.currentTime - expectedTime) > 0.05) {
          node.currentTime = expectedTime;
        }
      }
    } else {
      if (!node.paused) node.pause();
    }
  }
}

function loadClipPreview(clip, targetLocalTime = null) {
  S.activeClipIdx = S.clips.findIndex(c => c.id === clip.id);
  const newSrc = `/data/video_editor/source_clips/${encodeURIComponent(clip.source_video_path.split('/').pop())}`;
  if (video.src !== window.location.origin + newSrc) {
    video.src = newSrc;
  }
  video.currentTime = (targetLocalTime !== null) ? targetLocalTime : (clip.trim_start || 0);
  video.style.opacity = clip.opacity !== undefined ? clip.opacity : 1;
  video.style.transform = 'scale(1)';
  document.getElementById('noClipMsg').style.display = 'none';
  updateSmoothFades();
}

function syncPreviewAspect() {
  const ratio = `${S.canvasW}/${S.canvasH}`;
  document.getElementById('videoWrapper').style.aspectRatio = ratio;
  document.documentElement.style.setProperty('--preview-ar', ratio);
}

window.addEventListener('resize', () => {
  if (currentPanel === 'inpaint') {
    syncInpaintCanvasPosition();
    drawInpaintOverlay();
  }
});

video.addEventListener('loadedmetadata', () => {
  if (currentPanel === 'inpaint') {
    syncInpaintCanvasPosition();
    drawInpaintOverlay();
  }
});

video.addEventListener('timeupdate', () => {
  const t = video.currentTime;

  // ── Enforce trim_end & animations for the currently active clip ──
  const activeClip = S.clips[S.activeClipIdx];
  if (activeClip) {
    const trimStart = activeClip.trim_start || 0;
    const trimEnd = activeClip.trim_end || activeClip.duration_seconds || video.duration || Infinity;
    
    // Process Opacity + Fades
    const baseOp = activeClip.opacity !== undefined ? activeClip.opacity : 1;
    let currOp = baseOp;
    
    const fi = activeClip.fade_in || 0;
    if (fi > 0 && t < trimStart + fi) {
      currOp = baseOp * ((t - trimStart) / fi);
    }
    const fo = activeClip.fade_out || 0;
    if (fo > 0 && t > trimEnd - fo) {
      currOp = baseOp * ((trimEnd - t) / fo);
    }
    video.style.opacity = Math.max(0, Math.min(baseOp, currOp));

    if (t >= trimEnd - 0.05) {
      video.pause();
      // Auto-advance to next clip if playing the full sequence
      if (S.playing) {
        playNextClip();
        return;
      } else {
        // Just clamp to trim_end on scrub
        video.currentTime = trimEnd;
        S.playing = false;
        updatePlayIcon();
      }
    }
  }

  // Map video time back to global playhead position
  if (activeClip) {
    let offset = 0;
    for (let i = 0; i < S.activeClipIdx; i++) {
      offset += (S.clips[i].trim_end||S.clips[i].duration_seconds||0) - (S.clips[i].trim_start||0);
    }
    S.playheadSec = offset + (t - (activeClip.trim_start||0));
  } else {
    S.playheadSec = t;
  }
  if (S.totalDur > 0) {
    document.getElementById('seekBar').value = (S.playheadSec / S.totalDur) * 1000;
  }
  document.getElementById('timecode').textContent = fmtDur(S.playheadSec);
  document.getElementById('duration').textContent = fmtDur(S.totalDur);
  updatePlayheadPos();
  syncAudioPlayers();
});

video.addEventListener('durationchange', () => {
  document.getElementById('duration').textContent = fmtDur(S.totalDur || video.duration || 0);
});

video.addEventListener('ended', () => {
  if (S.playing) {
    playNextClip();
  } else {
    S.playing = false;
    updatePlayIcon();
  }
});

/* Play the next clip in sequence, or stop if at the end */
function playNextClip() {
  const nextIdx = S.activeClipIdx + 1;
  if (nextIdx < S.clips.length) {
    const nextClip = S.clips[nextIdx];
    loadClipPreview(nextClip);
    video.oncanplay = () => {
      video.oncanplay = null;
      video.play().catch(() => {});
    };
  } else {
    // End of all clips
    S.playing = false;
    S.activeClipIdx = -1;
    updatePlayIcon();
  }
}

document.getElementById('seekBar').addEventListener('input', e => {
  const targetSec = (+e.target.value / 1000) * (S.totalDur || 0);
  setPlayhead(targetSec);
});

document.getElementById('volSlider').addEventListener('input', e => {
  video.volume = e.target.value / 100;
});

document.getElementById('playBtn').addEventListener('click', togglePlay);
document.getElementById('skipBackBtn').addEventListener('click', () => { video.currentTime = Math.max(0, video.currentTime - 5); });
document.getElementById('skipFwdBtn').addEventListener('click', () => { video.currentTime += 5; });
document.getElementById('fullscreenBtn').addEventListener('click', () => {
  const w = document.getElementById('videoWrapper');
  if (document.fullscreenElement) document.exitFullscreen();
  else w.requestFullscreen();
});

let animFrameId = null;

function updateSmoothFades() {
  const t = video.currentTime;
  const activeClip = S.clips[S.activeClipIdx];
  if (activeClip) {
    const trimStart = activeClip.trim_start || 0;
    const trimEnd = (activeClip.trim_end && activeClip.trim_end > 0) ? activeClip.trim_end : (activeClip.duration_seconds || video.duration || Infinity);
    const baseOp = activeClip.opacity !== undefined ? activeClip.opacity : 1;
    
    let fiMult = 1.0;
    const fi = activeClip.fade_in || 0;
    if (fi > 0) {
      if (t <= trimStart) {
        fiMult = 0.0;
      } else if (t < trimStart + fi) {
        fiMult = (t - trimStart) / fi;
      }
    }
    
    let foMult = 1.0;
    const fo = activeClip.fade_out || 0;
    if (fo > 0) {
      if (t >= trimEnd) {
        foMult = 0.0;
      } else if (t > trimEnd - fo) {
        foMult = (trimEnd - t) / fo;
      }
    }
    
    const currOp = baseOp * Math.max(0, Math.min(1, Math.min(fiMult, foMult)));
    video.style.opacity = Math.max(0, Math.min(1, currOp));

    // Process Zoom In / Zoom Out
    const clipDur = Math.max(0.1, trimEnd - trimStart);
    const progress = Math.max(0, Math.min(1, (t - trimStart) / clipDur));
    const zoom = activeClip.zoom_effect || 'none';
    let scale = 1.0;
    if (zoom === 'zoom_in') {
      scale = 1.0 + (progress * 0.25);
    } else if (zoom === 'zoom_out') {
      scale = 1.25 - (progress * 0.25);
    }
    video.style.transform = `scale(${scale.toFixed(3)})`;
    video.style.transformOrigin = 'center center';
    const c = document.getElementById('inpaintCanvas');
    if (c) {
      c.style.transform = `scale(${scale.toFixed(3)})`;
      c.style.transformOrigin = 'center center';
    }
  } else {
    video.style.opacity = 1;
    video.style.transform = 'scale(1)';
    const c = document.getElementById('inpaintCanvas');
    if (c) c.style.transform = 'scale(1)';
  }
  syncAudioPlayers();
  drawInpaintOverlay();
  updateCaptionOverlay();

  if (S.playing) {
    animFrameId = requestAnimationFrame(updateSmoothFades);
  }
}

function startAnimLoop() {
  if (animFrameId) cancelAnimationFrame(animFrameId);
  animFrameId = requestAnimationFrame(updateSmoothFades);
}

function stopAnimLoop() {
  if (animFrameId) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
  }
  updateSmoothFades();
}

function togglePlay() {
  if (video.paused) {
    // If no clip loaded yet, start from clip 0
    if (!video.src && S.clips.length) {
      loadClipPreview(S.clips[0]);
      video.oncanplay = () => {
        video.oncanplay = null;
        video.play().catch(() => {});
        S.playing = true;
        updatePlayIcon();
        startAnimLoop();
      };
      return;
    }
    // If clip is at/past trim_end, restart from beginning of clip 0
    const active = S.clips[S.activeClipIdx];
    if (active) {
      const trimEnd = active.trim_end || active.duration_seconds || video.duration;
      if (video.currentTime >= trimEnd - 0.05) {
        loadClipPreview(S.clips[0]);
        video.oncanplay = () => {
          video.oncanplay = null;
          video.play().catch(() => {});
          S.playing = true;
          updatePlayIcon();
          startAnimLoop();
        };
        return;
      }
    }
    video.play().catch(() => {});
    S.playing = true;
    startAnimLoop();
  } else {
    video.pause();
    S.playing = false;
    stopAnimLoop();
  }
  updatePlayIcon();
}

function updatePlayIcon() {
  document.getElementById('playIcon').innerHTML = S.playing
    ? '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'
    : '<polygon points="5 3 19 12 5 21 5 3"/>';
}

function syncVideoToPlayhead() {
  if (!S.clips || !S.clips.length) return;
  let cursor = 0;
  for (let i = 0; i < S.clips.length; i++) {
    const clip = S.clips[i];
    const dur = (clip.trim_end || clip.duration_seconds || 0) - (clip.trim_start || 0);
    if (S.playheadSec <= cursor + dur + 0.001 || i === S.clips.length - 1) {
      const localT = (clip.trim_start || 0) + Math.max(0, S.playheadSec - cursor);
      if (S.activeClipIdx !== i) {
        loadClipPreview(clip);
      }
      if (Math.abs(video.currentTime - localT) > 0.05) {
        video.currentTime = localT;
      }
      return;
    }
    cursor += dur;
  }
}

function updateTimecode() {
  document.getElementById('timecode').textContent = fmtDur(S.playheadSec);
}

/* ─────────────────────────────────────────────────────────────────────────────
   CANVAS MODAL
───────────────────────────────────────────────────────────────────────────── */
document.getElementById('canvasBadge').onclick = () => openModal('canvasModal');

document.querySelectorAll('.canvasPill').forEach(pill => {
  pill.onclick = () => {
    document.querySelectorAll('.canvasPill').forEach(p => p.classList.remove('selected'));
    pill.classList.add('selected');
  };
});

async function applyCanvas() {
  const pill = document.querySelector('.canvasPill.selected');
  if (!pill) return;
  const w = +pill.dataset.w, h = +pill.dataset.h;
  try {
    await api(`/api/video-editor/projects/${S.projectId}`, 'PATCH', { canvas_width:w, canvas_height:h });
    S.canvasW = w; S.canvasH = h;
    document.getElementById('canvasBadge').textContent = `${w}×${h}`;
    syncPreviewAspect();
    closeModal('canvasModal');
    toast(`Canvas: ${w}×${h}`);
  } catch(e) { toast(e.message, true); }
}

/* ─────────────────────────────────────────────────────────────────────────────
   EXPORT MODAL
───────────────────────────────────────────────────────────────────────────── */
document.getElementById('exportBtn').onclick = () => {
  if (!S.clips.length) { toast('Add clips before exporting', true); return; }
  // Pre-select resolution matching canvas
  document.getElementById('expRes').value = `${S.canvasW}x${S.canvasH}`;
  const hasInpaintAndZoom = S.clips.some(c => (c.watermark_regions && c.watermark_regions.length > 0) && c.zoom_effect && c.zoom_effect !== 'none');
  const noticeBox = document.getElementById('expEraseNotice');
  if (noticeBox) noticeBox.style.display = hasInpaintAndZoom ? 'block' : 'none';
  openModal('exportModal');
};

let currentActiveJobId = null;

async function startExport() {
  const res  = document.getElementById('expRes').value;
  const qual = document.getElementById('expQuality').value;
  const fpsV = document.getElementById('expFps').value;
  const eraseFirst = document.getElementById('expEraseFirst')?.checked ?? true;
  closeModal('exportModal');
  try {
    const job = await api(`/api/video-editor/projects/${S.projectId}/export`, 'POST', {
      resolution:   res,
      quality_tier: qual,
      fps:          fpsV ? +fpsV : null,
      erase_first:  eraseFirst,
    });
    currentActiveJobId = job.id;
    updateExportProgressModal({ status: 'processing', progress_pct: 5 });
    openModal('exportProgressModal');
    openPanel('export');
    startJobPolling();
  } catch(e) { toast(e.message, true); }
}

/* ─────────────────────────────────────────────────────────────────────────────
   JOBS POLL
───────────────────────────────────────────────────────────────────────────── */
async function loadJobs() {
  if (currentPanel === 'export') renderJobsPanel();
}

function startJobPolling() {
  if (S.jobPollTimer) return;
  S.jobPollTimer = setInterval(async () => {
    try {
      const jobs = await api('/api/video-editor/jobs');
      const activeJob = jobs.find(j => j.status === 'processing');
      if (activeJob) {
        currentActiveJobId = activeJob.id;
        updateExportProgressModal(activeJob);
      } else if (currentActiveJobId) {
        const finishedJob = jobs.find(j => j.id === currentActiveJobId);
        if (finishedJob) {
          updateExportProgressModal(finishedJob);
          if (finishedJob.status === 'done') {
            toast('Export Complete! Download your video ✓');
            setTimeout(() => closeModal('exportProgressModal'), 1200);
          }
        }
        currentActiveJobId = null;
      }

      const anyProcessing = jobs.some(j => j.status === 'processing');
      if (currentPanel === 'export') renderJobsPanel();
      if (!anyProcessing) { clearInterval(S.jobPollTimer); S.jobPollTimer = null; }
    } catch(_) {}
  }, 500);
}

function updateExportProgressModal(job) {
  const modal = document.getElementById('exportProgressModal');
  if (!modal || modal.style.display === 'none') return;
  const pct = job.progress_pct || 0;
  document.getElementById('expProgPct').textContent = pct + '%';
  document.getElementById('expProgFill').style.width = pct + '%';
  document.getElementById('expProgStatus').textContent = job.status === 'done' ? 'Export Complete ✓' : (job.status === 'failed' ? 'Export Failed' : 'Encoding frames...');
  const stopBtn = document.getElementById('expProgStopBtn');
  if (stopBtn) stopBtn.style.display = job.status === 'processing' ? 'inline-block' : 'none';
}

async function stopActiveExport() {
  if (!currentActiveJobId) return;
  try {
    await api(`/api/video-editor/jobs/${currentActiveJobId}/cancel`, 'POST');
    toast('Export stopped');
    closeModal('exportProgressModal');
    renderJobsPanel();
  } catch(e) { toast(e.message, true); }
}

/* ─────────────────────────────────────────────────────────────────────────────
   SAVE
───────────────────────────────────────────────────────────────────────────── */
document.getElementById('saveBtn').onclick = async () => {
  const title = document.getElementById('projectTitle').value.trim() || 'Untitled Project';
  try {
    await api(`/api/video-editor/projects/${S.projectId}`, 'PATCH', { title });
    toast('Project saved ✓');
  } catch(e) { toast(e.message, true); }
};

document.getElementById('projectTitle').addEventListener('blur', async e => {
  try {
    await api(`/api/video-editor/projects/${S.projectId}`, 'PATCH', { title: e.target.value.trim() || 'Untitled Project' });
  } catch(_) {}
});

/* ─────────────────────────────────────────────────────────────────────────────
   ADD CLIP / AUDIO BUTTONS
───────────────────────────────────────────────────────────────────────────── */
document.getElementById('addClipBtn').onclick = () => {
  openPanel('media');
  document.getElementById('videoFileInput').click();
};
document.getElementById('addAudioBtn').onclick = () => {
  openPanel('audio');
  document.getElementById('audioFileInput').click();
};

/* ─────────────────────────────────────────────────────────────────────────────
   GLOBAL DROP TARGET
───────────────────────────────────────────────────────────────────────────── */
document.getElementById('previewArea').addEventListener('dragover', e => {
  e.preventDefault();
  e.currentTarget.style.outline = '2px solid var(--accent)';
});
document.getElementById('previewArea').addEventListener('dragleave', e => {
  e.currentTarget.style.outline = '';
});
document.getElementById('previewArea').addEventListener('drop', e => {
  e.preventDefault();
  e.currentTarget.style.outline = '';
  handleVideoFiles(e.dataTransfer.files);
});

/* ─────────────────────────────────────────────────────────────────────────────
   MODAL HELPERS
───────────────────────────────────────────────────────────────────────────── */
function openModal(id)  { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }
document.querySelectorAll('.modalOverlay').forEach(ov => {
  ov.addEventListener('click', e => { if (e.target === ov) ov.classList.remove('open'); });
});

/* ─────────────────────────────────────────────────────────────────────────────
   KEYBOARD SHORTCUTS
───────────────────────────────────────────────────────────────────────────── */
function bindEvents() {
  document.addEventListener('keydown', e => {
    const active = document.activeElement;
    const tag = active ? active.tagName : '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if (e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar') {
      e.preventDefault();
      if (active && active.tagName === 'BUTTON') active.blur();
      togglePlay();
      return;
    }

    if ((e.metaKey || e.ctrlKey) && (e.code === 'KeyZ' || e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      if (active && active.tagName === 'BUTTON') active.blur();
      if (e.shiftKey) redo();
      else undo();
      return;
    }

    if ((e.metaKey || e.ctrlKey) && (e.code === 'KeyY' || e.key === 'y' || e.key === 'Y')) {
      e.preventDefault();
      if (active && active.tagName === 'BUTTON') active.blur();
      redo();
      return;
    }

    switch(e.key) {
      case 'ArrowLeft':
        video.currentTime = Math.max(0, video.currentTime - (e.shiftKey ? 5 : 0.1));
        break;
      case 'ArrowRight':
        video.currentTime += (e.shiftKey ? 5 : 0.1);
        break;
      case 'j': case 'J':
        video.currentTime = Math.max(0, video.currentTime - 5); break;
      case 'l': case 'L':
        video.currentTime += 5; break;
      case 'Delete': case 'Backspace':
        triggerDelete();
        break;
      case 'e': case 'E':
        if (!S.clips.length) break;
        openModal('exportModal'); break;
      case 'f': case 'F':
        document.getElementById('fullscreenBtn').click(); break;
      case 'b': case 'B':
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault();
          triggerSplit();
        }
        break;
      case 's': case 'S':
        if (e.metaKey || e.ctrlKey) { e.preventDefault(); document.getElementById('saveBtn').click(); }
        break;
      case 'Escape':
        clearSelection();
        document.querySelectorAll('.modalOverlay.open').forEach(m => m.classList.remove('open'));
        break;
    }
  });
}

/* ─────────────────────────────────────────────────────────────────────────────
   UTILS
───────────────────────────────────────────────────────────────────────────── */
function fmtDur(sec) {
  if (!sec || isNaN(sec)) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2,'0')}`;
}

function escHtml(str) {
  return String(str||'')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

/* ─────────────────────────────────────────────────────────────────────────────
   VOICE COMMANDED EXECUTION AGENT
───────────────────────────────────────────────────────────────────────────── */
let voiceAgentActive = false;
let voiceRecognition = null;
let spokenStatusTimer = null;
let lastSpokenTime = 0;

function speakText(text) {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel(); // clear queue for instant response
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 1.1;
  u.pitch = 1.0;
  window.speechSynthesis.speak(u);
}

function updateVoiceUI(statusText, isListening = true) {
  const overlay = document.getElementById('voiceAgentOverlay');
  const badge = document.getElementById('voiceAgentBtn');
  if (overlay) {
    overlay.style.display = voiceAgentActive ? 'flex' : 'none';
    document.getElementById('voiceStatusText').textContent = statusText || (isListening ? 'Listening for voice commands...' : 'Voice mode idle');
    document.getElementById('voiceMicPulse').style.background = isListening ? '#ef4444' : 'var(--purple)';
  }
  if (badge) {
    badge.style.background = voiceAgentActive ? 'rgba(239,68,68,0.2)' : 'rgba(168,85,247,0.15)';
    badge.style.borderColor = voiceAgentActive ? 'var(--red)' : 'var(--purple)';
    badge.style.color = voiceAgentActive ? 'var(--red)' : 'var(--purple)';
    badge.innerHTML = `<span style="font-size:14px">🎙️</span> Voice Mode: ${voiceAgentActive ? 'ACTIVE (Listening)' : 'OFF'}`;
  }
}

function toggleVoiceAgent() {
  voiceAgentActive = !voiceAgentActive;
  if (voiceAgentActive) {
    initVoiceRecognition();
    speakText("Voice mode activated. Speak your instructions.");
    toast("🎙️ Voice Agent Listening...");
    start10SecSpokenStatusTimer();
  } else {
    if (voiceRecognition) { try { voiceRecognition.stop(); } catch(_) {} }
    if (spokenStatusTimer) { clearInterval(spokenStatusTimer); spokenStatusTimer = null; }
    speakText("Voice mode deactivated.");
    toast("Voice Mode OFF");
  }
  updateVoiceUI(voiceAgentActive ? "Listening for spoken commands..." : "Voice Mode OFF");
}

function initVoiceRecognition() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    toast("Web Speech API not supported in this browser. Please use Chrome/Safari.", true);
    voiceAgentActive = false;
    updateVoiceUI("Speech recognition unavailable", false);
    return;
  }

  voiceRecognition = new SpeechRec();
  voiceRecognition.continuous = true;
  voiceRecognition.interimResults = true;
  voiceRecognition.lang = 'en-US';

  voiceRecognition.onresult = (e) => {
    let interim = '';
    let finalCmd = '';
    for (let i = e.resultIndex; i < e.results.length; ++i) {
      if (e.results[i].isFinal) {
        finalCmd += e.results[i][0].transcript;
      } else {
        interim += e.results[i][0].transcript;
      }
    }

    const textToProcess = (finalCmd || interim).toLowerCase().trim();
    if (textToProcess) {
      updateVoiceUI(`" ${textToProcess} "`);
    }

    if (finalCmd) {
      handleVoiceCommand(finalCmd.toLowerCase().trim());
    }
  };

  voiceRecognition.onerror = (err) => {
    console.warn("Voice recognition error:", err.error);
    if (voiceAgentActive && err.error !== 'no-speech') {
      setTimeout(() => { try { voiceRecognition.start(); } catch(_) {} }, 1000);
    }
  };

  voiceRecognition.onend = () => {
    if (voiceAgentActive) {
      try { voiceRecognition.start(); } catch(_) {}
    }
  };

  try { voiceRecognition.start(); } catch(_) {}
}

function handleVoiceCommand(cmd) {
  console.log("Processing voice command:", cmd);

  // 1. INTERRUPTION HANDLING (Rules: "stop", "pause", "wait", "cancel", "hold on")
  if (cmd.includes('stop') || cmd.includes('pause') || cmd.includes('wait') || cmd.includes('cancel') || cmd.includes('hold on')) {
    speakText("Stopped.");
    toast("⏹ Stopped.");
    const v = document.getElementById('previewVideo');
    if (v) v.pause();
    if (currentActiveJobId) {
      stopActiveExport();
    }
    updateVoiceUI("Stopped. Listening for next command...");
    return;
  }

  // 2. PLAY / PAUSE
  if (cmd.includes('play') || cmd.includes('start video') || cmd.includes('resume')) {
    const v = document.getElementById('previewVideo');
    if (v) { v.play(); speakText("Playing video."); toast("Playing ▶"); }
    return;
  }

  // 3. SPLIT / CUT CLIP
  if (cmd.includes('split') || cmd.includes('cut clip') || cmd.includes('cut video')) {
    triggerSplit();
    speakText("Split clip at playhead position.");
    toast("✂️ Clip Split");
    return;
  }

  // 4. DELETE CLIP
  if (cmd.includes('delete') || cmd.includes('remove clip') || cmd.includes('trash')) {
    triggerDelete();
    speakText("Deleted selected clip.");
    toast("🗑 Clip Deleted");
    return;
  }

  // 5. EXPORT VIDEO
  if (cmd.includes('export') || cmd.includes('render') || cmd.includes('download video')) {
    speakText("Starting video export.");
    startExport();
    return;
  }

  // 6. CAPTIONS / SUBTITLES
  if (cmd.includes('caption') || cmd.includes('subtitle') || cmd.includes('transcribe')) {
    openPanel('captions');
    speakText("Opened auto captions panel.");
    return;
  }

  // 7. WATERMARK REMOVER
  if (cmd.includes('watermark') || cmd.includes('eraser') || cmd.includes('inpaint')) {
    openPanel('inpaint');
    speakText("Watermark eraser active. Draw a box over the logo.");
    return;
  }

  // 8. UNDO / REDO
  if (cmd.includes('undo')) {
    undo();
    speakText("Undid last action.");
    return;
  }
  if (cmd.includes('redo')) {
    redo();
    speakText("Redid action.");
    return;
  }
}

function start10SecSpokenStatusTimer() {
  if (spokenStatusTimer) clearInterval(spokenStatusTimer);
  spokenStatusTimer = setInterval(async () => {
    if (!voiceAgentActive) return;
    const now = Date.now();
    if (now - lastSpokenTime < 9000) return;

    try {
      const jobs = await api('/api/video-editor/jobs');
      const processingJob = jobs.find(j => j.status === 'processing');
      if (processingJob) {
        const pct = processingJob.progress_pct || 0;
        speakText(`Exporting video, ${pct} percent complete.`);
        lastSpokenTime = now;
        return;
      }
    } catch(_) {}

    const v = document.getElementById('previewVideo');
    if (v && !v.paused) {
      speakText(`Playing timeline at ${fmtDur(v.currentTime)}.`);
      lastSpokenTime = now;
    }
  }, 10000);
}




/* ─────────────────────────────────────────────────────────────────────────────
   CAPCUT-STYLE INTERACTIVE VIEWPORT CROP & ZOOM ENGINE
───────────────────────────────────────────────────────────────────────────── */
let isViewportDragging = false;
let viewportDragMode = null; // 'pan' | 'handle-tl' | 'handle-tr' | 'handle-bl' | 'handle-br' | 'handle-t' | 'handle-b' | 'handle-l' | 'handle-r'
let dragStartX = 0, dragStartY = 0;
let initialCropState = null;

function initCapCutViewportCrop() {
  const wrapper = document.getElementById('videoWrapper');
  if (!wrapper) return;

  // Create bounding overlay if not exists
  let overlay = document.getElementById('viewportCropOverlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'viewportCropOverlay';
    overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:20;display:none;';
    overlay.innerHTML = `
      <div id="viewportBoundingBox" style="position:absolute;border:2px dashed #a855f7;box-shadow:0 0 12px rgba(168,85,247,0.5);pointer-events:auto;cursor:move;">
        <div class="vpHandle handle-tl" data-handle="handle-tl" style="position:absolute;top:-6px;left:-6px;width:12px;height:12px;background:#ffffff;border:2px solid #a855f7;border-radius:2px;cursor:nwse-resize;"></div>
        <div class="vpHandle handle-tr" data-handle="handle-tr" style="position:absolute;top:-6px;right:-6px;width:12px;height:12px;background:#ffffff;border:2px solid #a855f7;border-radius:2px;cursor:nesw-resize;"></div>
        <div class="vpHandle handle-bl" data-handle="handle-bl" style="position:absolute;bottom:-6px;left:-6px;width:12px;height:12px;background:#ffffff;border:2px solid #a855f7;border-radius:2px;cursor:nesw-resize;"></div>
        <div class="vpHandle handle-br" data-handle="handle-br" style="position:absolute;bottom:-6px;right:-6px;width:12px;height:12px;background:#ffffff;border:2px solid #a855f7;border-radius:2px;cursor:nwse-resize;"></div>
        <div style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:16px;height:16px;border:1px solid rgba(255,255,255,0.7);border-radius:50%;pointer-events:none;"></div>
      </div>
    `;
    wrapper.appendChild(overlay);
  }

  // Click on video selects the active clip
  wrapper.addEventListener('click', (e) => {
    if (e.target.closest('#viewportBoundingBox')) return;
    const clip = S.clips[S.activeClipIdx] || S.clips[0];
    if (clip) {
      selectItem(clip.id, 'clip');
      updateViewportCropOverlay();
    }
  });

  // Wheel zoom on wrapper when clip selected
  wrapper.addEventListener('wheel', (e) => {
    const clip = S.clips.find(c => c.id === S.selectedId && S.selectedType === 'clip');
    if (!clip) return;
    e.preventDefault();
    const zoomFactor = e.deltaY < 0 ? 1.05 : 0.95;
    let currW = clip.crop_w || clip.width || 1080;
    let currH = clip.crop_h || clip.height || 1920;

    let newW = Math.max(100, Math.round(currW / zoomFactor));
    let newH = Math.max(100, Math.round(currH / zoomFactor));

    clip.crop_w = newW;
    clip.crop_h = newH;
    patchClip(clip.id, { crop_w: newW, crop_h: newH });
    updateViewportCropOverlay();
    toast(`Zoom: ${Math.round((clip.width || 1080) / newW * 100)}%`);
  }, { passive: false });

  // Mouse drag pan & crop handle resize
  wrapper.addEventListener('mousedown', (e) => {
    const clip = S.clips.find(c => c.id === S.selectedId && S.selectedType === 'clip');
    if (!clip) return;

    const handleEl = e.target.closest('.vpHandle');
    const bbox = e.target.closest('#viewportBoundingBox');

    if (handleEl) {
      isViewportDragging = true;
      viewportDragMode = handleEl.dataset.handle;
    } else if (bbox) {
      isViewportDragging = true;
      viewportDragMode = 'pan';
    }

    if (isViewportDragging) {
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      initialCropState = {
        crop_x: clip.crop_x || 0,
        crop_y: clip.crop_y || 0,
        crop_w: clip.crop_w || clip.width || 1080,
        crop_h: clip.crop_h || clip.height || 1920,
      };
      e.stopPropagation();
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (!isViewportDragging || !initialCropState) return;
    const clip = S.clips.find(c => c.id === S.selectedId && S.selectedType === 'clip');
    if (!clip) return;

    const dx = e.clientX - dragStartX;
    const dy = e.clientY - dragStartY;

    if (viewportDragMode === 'pan') {
      clip.crop_x = Math.max(0, initialCropState.crop_x - Math.round(dx * 2));
      clip.crop_y = Math.max(0, initialCropState.crop_y - Math.round(dy * 2));
    } else if (viewportDragMode === 'handle-br') {
      clip.crop_w = Math.max(100, initialCropState.crop_w + Math.round(dx * 2));
      clip.crop_h = Math.max(100, initialCropState.crop_h + Math.round(dy * 2));
    }

    updateViewportCropOverlay();
  });

  window.addEventListener('mouseup', () => {
    if (isViewportDragging) {
      isViewportDragging = false;
      const clip = S.clips.find(c => c.id === S.selectedId && S.selectedType === 'clip');
      if (clip) {
        patchClip(clip.id, {
          crop_x: clip.crop_x,
          crop_y: clip.crop_y,
          crop_w: clip.crop_w,
          crop_h: clip.crop_h,
        });
      }
    }
  });
}

function updateViewportCropOverlay() {
  const overlay = document.getElementById('viewportCropOverlay');
  const bbox = document.getElementById('viewportBoundingBox');
  if (!overlay || !bbox) return;

  const clip = S.clips.find(c => c.id === S.selectedId && S.selectedType === 'clip');
  if (!clip) {
    overlay.style.display = 'none';
    return;
  }

  overlay.style.display = 'block';
  const origW = clip.width || 1080;
  const origH = clip.height || 1920;
  const cropW = clip.crop_w || origW;
  const cropH = clip.crop_h || origH;
  const cropX = clip.crop_x || 0;
  const cropY = clip.crop_y || 0;

  const scaleW = cropW / origW;
  const scaleH = cropH / origH;
  const leftPct = (cropX / origW) * 100;
  const topPct = (cropY / origH) * 100;
  const wPct = scaleW * 100;
  const hPct = scaleH * 100;

  bbox.style.left = `${leftPct}%`;
  bbox.style.top = `${topPct}%`;
  bbox.style.width = `${wPct}%`;
  bbox.style.height = `${hPct}%`;
}

// Hook overlay update on select & DOM load
document.addEventListener('DOMContentLoaded', () => {
  setTimeout(initCapCutViewportCrop, 500);
});
