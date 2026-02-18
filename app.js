/* app.js - Main controller */
const App = (() => {
  // DOM elements
  const $ = (sel) => document.querySelector(sel);
  const el = {
    statusBadge: $('#statusBadge'),
    speechKey: $('#speechKey'),
    speechRegion: $('#speechRegion'),
    cloudEnv: $('#cloudEnv'),
    customDomain: $('#customDomain'),
    btnTestConnection: $('#btnTestConnection'),
    connectionStatus: $('#connectionStatus'),
    chkSystemAudio: $('#chkSystemAudio'),
    chkMicrophone: $('#chkMicrophone'),
    chkTranscribe: $('#chkTranscribe'),
    recognitionLang: $('#recognitionLang'),
    btnStart: $('#btnStart'),
    btnPause: $('#btnPause'),
    btnStop: $('#btnStop'),
    recordingStatus: $('#recordingStatus'),
    recTimer: $('#recTimer'),
    recSize: $('#recSize'),
    subtitleOverlay: $('#subtitleOverlay'),
    subtitleInterim: $('#subtitleInterim'),
    subtitleFinal: $('#subtitleFinal'),
    previewSection: $('#previewSection'),
    videoPreview: $('#videoPreview'),
    btnDownloadVideo: $('#btnDownloadVideo'),
    btnRetranscribe: $('#btnRetranscribe'),
    retranscribeProgress: $('#retranscribeProgress'),
    retranscribeBar: $('#retranscribeBar'),
    retranscribeStatus: $('#retranscribeStatus'),
    resultSection: $('#resultSection'),
    transcriptText: $('#transcriptText'),
    btnExportSRT: $('#btnExportSRT'),
    btnExportTXT: $('#btnExportTXT'),
    btnCopyText: $('#btnCopyText'),
    historyList: $('#historyList'),
    settingsPanel: $('#settingsPanel'),
    autoStopMinutes: $('#autoStopMinutes')
  };

  let timerInterval = null;
  let autoStopTimeout = null;
  let currentSegments = [];
  let currentVideoBlob = null;
  let currentBasename = '';

  function init() {
    // Check browser support
    const issues = Recorder.checkSupport();
    if (issues.length > 0) {
      alert('浏览器兼容性问题:\n' + issues.join('\n'));
    }

    // Load saved settings
    loadSettings();

    // Register Service Worker
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    // Update online status
    updateOnlineStatus();
    window.addEventListener('online', updateOnlineStatus);
    window.addEventListener('offline', updateOnlineStatus);

    // Bind events
    bindEvents();

    // Load history
    renderHistory();
  }

  function getSettings() {
    return {
      key: el.speechKey.value.trim(),
      region: el.speechRegion.value,
      cloud: el.cloudEnv.value,
      customDomain: el.customDomain.value.trim(),
      lang: el.recognitionLang.value
    };
  }

  function loadSettings() {
    el.speechKey.value = localStorage.getItem('ss_speechKey') || '';
    el.speechRegion.value = localStorage.getItem('ss_speechRegion') || 'chinaeast2';
    el.cloudEnv.value = localStorage.getItem('ss_cloudEnv') || 'china';
    el.customDomain.value = localStorage.getItem('ss_customDomain') || '';
  }

  function saveSettings() {
    localStorage.setItem('ss_speechKey', el.speechKey.value.trim());
    localStorage.setItem('ss_speechRegion', el.speechRegion.value);
    localStorage.setItem('ss_cloudEnv', el.cloudEnv.value);
    localStorage.setItem('ss_customDomain', el.customDomain.value.trim());
  }

  function updateOnlineStatus() {
    if (navigator.onLine) {
      el.statusBadge.textContent = '在线';
      el.statusBadge.className = 'badge badge-online';
    } else {
      el.statusBadge.textContent = '离线';
      el.statusBadge.className = 'badge badge-offline';
    }
  }

  function bindEvents() {
    // Settings auto-save
    el.speechKey.addEventListener('change', saveSettings);
    el.speechRegion.addEventListener('change', saveSettings);
    el.cloudEnv.addEventListener('change', saveSettings);
    el.customDomain.addEventListener('change', saveSettings);

    // Test connection
    el.btnTestConnection.addEventListener('click', handleTestConnection);

    // Recording controls
    el.btnStart.addEventListener('click', handleStart);
    el.btnPause.addEventListener('click', handlePause);
    el.btnStop.addEventListener('click', handleStop);

    // Preview & export
    el.btnDownloadVideo.addEventListener('click', handleDownloadVideo);
    el.btnRetranscribe.addEventListener('click', handleRetranscribe);
    el.btnExportSRT.addEventListener('click', handleExportSRT);
    el.btnExportTXT.addEventListener('click', handleExportTXT);
    el.btnCopyText.addEventListener('click', handleCopyText);
  }

  // ── Test Connection ──
  async function handleTestConnection() {
    const s = getSettings();

    if (!s.key) {
      el.connectionStatus.textContent = '请输入 Speech Key';
      el.connectionStatus.className = 'status-err';
      return;
    }

    el.btnTestConnection.disabled = true;
    el.connectionStatus.textContent = '测试中...';
    el.connectionStatus.className = '';

    saveSettings();

    const result = await Transcriber.testConnection(s.key, s.region, s.cloud, s.customDomain);

    el.btnTestConnection.disabled = false;
    if (result.ok) {
      el.connectionStatus.textContent = '连接成功';
      el.connectionStatus.className = 'status-ok';
    } else {
      el.connectionStatus.textContent = '失败: ' + result.error;
      el.connectionStatus.className = 'status-err';
    }
  }

  // ── Start Recording ──
  async function handleStart() {
    const systemAudio = el.chkSystemAudio.checked;
    const microphone = el.chkMicrophone.checked;
    const transcribe = el.chkTranscribe.checked;
    const s = getSettings();

    if (!systemAudio && !microphone) {
      alert('请至少选择一个音频源（系统声音或麦克风）');
      return;
    }

    // Reset state
    currentSegments = [];
    currentVideoBlob = null;
    el.subtitleInterim.textContent = '';
    el.subtitleFinal.textContent = '';
    el.previewSection.classList.add('hidden');
    el.resultSection.classList.add('hidden');
    el.retranscribeProgress.classList.add('hidden');

    // Generate basename for this recording
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    currentBasename = `rec_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

    try {
      // Start screen capture
      const streams = await Recorder.startCapture({ systemAudio, microphone });

      // Set up recorder callbacks
      Recorder.setCallbacks({
        onStop: (blob) => onRecordingStop(blob)
      });

      // Start recording
      Recorder.startRecording();

      // Start transcription if enabled
      if (transcribe && s.key) {
        try {
          Transcriber.init(s.key, s.region, s.cloud, s.lang, s.customDomain);
          Transcriber.setCallbacks({
            onInterim: (text) => {
              el.subtitleInterim.textContent = text;
              scrollSubtitles();
            },
            onFinal: (segment) => {
              currentSegments.push(segment);
              el.subtitleInterim.textContent = '';
              el.subtitleFinal.textContent += segment.text + '\n';
              scrollSubtitles();
            },
            onError: (msg) => {
              console.error('Transcription error:', msg);
            },
            onStatusChange: (status) => {
              console.log('Transcription status:', status);
            }
          });

          const audioStream = streams.audioStream;
          if (audioStream) {
            await Transcriber.startRealtime(audioStream);
            el.subtitleOverlay.classList.remove('hidden');
          }
        } catch (err) {
          console.warn('实时转写启动失败，录屏继续:', err.message);
        }
      }

      // Update UI
      setRecordingUI(true);
      startTimer();
      startAutoStopTimer();

    } catch (err) {
      alert(err.message);
    }
  }

  // ── Pause / Resume ──
  function handlePause() {
    const state = Recorder.getState();
    if (state === 'recording') {
      Recorder.pauseRecording();
      el.btnPause.textContent = '继续';
      el.btnPause.classList.remove('btn-warning');
      el.btnPause.classList.add('btn-primary');
    } else if (state === 'paused') {
      Recorder.resumeRecording();
      el.btnPause.textContent = '暂停';
      el.btnPause.classList.remove('btn-primary');
      el.btnPause.classList.add('btn-warning');
    }
  }

  // ── Stop Recording ──
  async function handleStop() {
    setRecordingUI(false);
    stopTimer();
    clearAutoStopTimer();

    try {
      await Transcriber.stopRealtime();
    } catch (e) { /* ignore */ }

    Recorder.stopRecording();
  }

  function onRecordingStop(blob) {
    currentVideoBlob = blob;

    // Show preview
    const url = URL.createObjectURL(blob);
    el.videoPreview.src = url;
    el.previewSection.classList.remove('hidden');

    // Show result section - always visible after recording
    if (currentSegments.length > 0) {
      showTranscriptResult(currentSegments);
      // Auto-save SRT and TXT files
      SrtGenerator.downloadSRT(currentSegments, currentBasename);
      SrtGenerator.downloadTXT(currentSegments, currentBasename);
    } else {
      // Show empty result with hint
      el.resultSection.classList.remove('hidden');
      el.transcriptText.textContent = '(未检测到语音内容。可点击"重新转写"按钮对录制的视频重新进行语音识别)';
    }

    // Scroll to result
    el.resultSection.scrollIntoView({ behavior: 'smooth', block: 'start' });

    // Save to history
    Storage.saveRecording({
      duration: Recorder.getElapsed(),
      size: blob.size,
      segments: currentSegments,
      videoBlob: blob
    }).then(() => renderHistory()).catch(console.error);
  }

  // ── Download Video ──
  function handleDownloadVideo() {
    if (!currentVideoBlob) return;
    const url = URL.createObjectURL(currentVideoBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = currentBasename + '.webm';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // ── Retranscribe ──
  async function handleRetranscribe() {
    if (!currentVideoBlob) return;

    const s = getSettings();

    if (!s.key) {
      alert('请先配置 Azure Speech Key');
      el.settingsPanel.open = true;
      return;
    }

    el.retranscribeProgress.classList.remove('hidden');
    el.btnRetranscribe.disabled = true;
    el.retranscribeStatus.textContent = '正在解码音频...';
    el.retranscribeBar.style.width = '0%';

    try {
      Transcriber.init(s.key, s.region, s.cloud, s.lang, s.customDomain);
      const segments = await Transcriber.transcribeBlob(currentVideoBlob, (progress) => {
        el.retranscribeBar.style.width = (progress * 100).toFixed(0) + '%';
        if (progress < 0.5) {
          el.retranscribeStatus.textContent = '正在推送音频数据...';
        } else if (progress < 1) {
          el.retranscribeStatus.textContent = '正在转写中...';
        } else {
          el.retranscribeStatus.textContent = '转写完成';
        }
      });

      currentSegments = segments;
      showTranscriptResult(segments);

      el.retranscribeStatus.textContent = `转写完成，共 ${segments.length} 段`;
    } catch (err) {
      el.retranscribeStatus.textContent = '转写失败: ' + err.message;
    }

    el.btnRetranscribe.disabled = false;
  }

  // ── Export ──
  function handleExportSRT() {
    if (currentSegments.length === 0) {
      alert('暂无转写内容');
      return;
    }
    SrtGenerator.downloadSRT(currentSegments, currentBasename);
  }

  function handleExportTXT() {
    if (currentSegments.length === 0) {
      alert('暂无转写内容');
      return;
    }
    SrtGenerator.downloadTXT(currentSegments, currentBasename);
  }

  async function handleCopyText() {
    if (currentSegments.length === 0) {
      alert('暂无转写内容');
      return;
    }
    const text = SrtGenerator.generateTXT(currentSegments);
    try {
      await navigator.clipboard.writeText(text);
      el.btnCopyText.textContent = '已复制';
      setTimeout(() => { el.btnCopyText.textContent = '复制文本'; }, 2000);
    } catch (e) {
      alert('复制失败，请手动选择文本复制');
    }
  }

  // ── UI Helpers ──
  function setRecordingUI(recording) {
    el.btnStart.disabled = recording;
    el.btnPause.disabled = !recording;
    el.btnStop.disabled = !recording;

    if (recording) {
      el.recordingStatus.classList.remove('hidden');
      el.statusBadge.textContent = '录制中';
      el.statusBadge.className = 'badge badge-recording';
      el.btnPause.textContent = '暂停';
      el.btnPause.classList.remove('btn-primary');
      el.btnPause.classList.add('btn-warning');
    } else {
      el.recordingStatus.classList.add('hidden');
      el.subtitleOverlay.classList.add('hidden');
      updateOnlineStatus();
    }
  }

  function startTimer() {
    const start = Date.now();
    timerInterval = setInterval(() => {
      const elapsed = Date.now() - start;
      el.recTimer.textContent = formatElapsed(elapsed);
      el.recSize.textContent = Storage.formatSize(Recorder.getCurrentSize());
    }, 500);
  }

  function stopTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  function startAutoStopTimer() {
    clearAutoStopTimer();
    const minutes = parseInt(el.autoStopMinutes.value, 10);
    if (!minutes || minutes <= 0) return;
    autoStopTimeout = setTimeout(() => {
      console.log(`Auto-stop: ${minutes} 分钟到，自动停止录制`);
      handleStop();
    }, minutes * 60 * 1000);
  }

  function clearAutoStopTimer() {
    if (autoStopTimeout) {
      clearTimeout(autoStopTimeout);
      autoStopTimeout = null;
    }
  }

  function formatElapsed(ms) {
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
  }

  function scrollSubtitles() {
    const overlay = el.subtitleOverlay;
    overlay.scrollTop = overlay.scrollHeight;
  }

  function showTranscriptResult(segments) {
    el.resultSection.classList.remove('hidden');
    el.transcriptText.textContent = segments.map(s => s.text).join('\n');
  }

  // ── History ──
  async function renderHistory() {
    try {
      const records = await Storage.getAll();
      if (records.length === 0) {
        el.historyList.innerHTML = '<p class="muted">暂无记录</p>';
        return;
      }
      el.historyList.innerHTML = records.map(r => {
        const date = new Date(r.date).toLocaleString('zh-CN');
        const duration = Storage.formatDuration(r.duration);
        const size = Storage.formatSize(r.size);
        const preview = r.previewText || '(无转写)';
        return `
          <div class="history-item" data-id="${r.id}">
            <div class="info">
              <div class="name">${date}</div>
              <div class="meta">${duration} | ${size} | ${r.segmentCount} 段</div>
              <div class="meta">${preview}</div>
            </div>
            <div class="actions">
              ${r.segments && r.segments.length > 0
                ? `<button class="btn btn-sm" onclick="App.exportHistorySRT(${r.id})">SRT</button>
                   <button class="btn btn-sm" onclick="App.exportHistoryTXT(${r.id})">TXT</button>`
                : ''
              }
              <button class="btn btn-sm btn-danger" onclick="App.deleteHistory(${r.id})">删除</button>
            </div>
          </div>
        `;
      }).join('');
    } catch (e) {
      el.historyList.innerHTML = '<p class="muted">加载失败</p>';
    }
  }

  async function exportHistorySRT(id) {
    const record = await Storage.getById(id);
    if (record && record.segments) {
      SrtGenerator.downloadSRT(record.segments);
    }
  }

  async function exportHistoryTXT(id) {
    const record = await Storage.getById(id);
    if (record && record.segments) {
      SrtGenerator.downloadTXT(record.segments);
    }
  }

  async function deleteHistory(id) {
    if (!confirm('确定删除此记录？')) return;
    await Storage.deleteById(id);
    renderHistory();
  }

  // Initialize on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  return {
    exportHistorySRT,
    exportHistoryTXT,
    deleteHistory
  };
})();
