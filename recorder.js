/* recorder.js - Screen recording engine */
const Recorder = (() => {
  let displayStream = null;
  let micStream = null;
  let combinedStream = null;
  let mediaRecorder = null;
  let audioContext = null;
  let chunks = [];
  let recordingBlob = null;
  let startTime = 0;

  // Callbacks
  let onDataAvailable = null;
  let onStop = null;

  async function startCapture(options = {}) {
    const { systemAudio = true, microphone = false } = options;

    // Request screen capture with system audio
    const displayMediaOpts = {
      video: { cursor: 'always' },
      audio: systemAudio ? {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        sampleRate: 48000
      } : false
    };

    try {
      displayStream = await navigator.mediaDevices.getDisplayMedia(displayMediaOpts);
    } catch (err) {
      throw new Error('屏幕捕获被取消或被拒绝: ' + err.message);
    }

    // Request microphone if needed
    if (microphone) {
      try {
        micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            sampleRate: 48000
          }
        });
      } catch (err) {
        console.warn('麦克风获取失败，仅使用系统音频:', err.message);
        micStream = null;
      }
    }

    // Build combined stream
    combinedStream = buildCombinedStream(displayStream, micStream);

    return {
      displayStream,
      micStream,
      combinedStream,
      audioStream: getAudioOnlyStream()
    };
  }

  function buildCombinedStream(display, mic) {
    const videoTrack = display.getVideoTracks()[0];
    const audioTracks = [];

    const displayAudioTracks = display.getAudioTracks();
    const hasSystemAudio = displayAudioTracks.length > 0;

    if (hasSystemAudio && mic) {
      // Mix system audio + microphone
      audioContext = new AudioContext();
      const dest = audioContext.createMediaStreamDestination();

      const sysSource = audioContext.createMediaStreamSource(
        new MediaStream(displayAudioTracks)
      );
      sysSource.connect(dest);

      const micSource = audioContext.createMediaStreamSource(mic);
      micSource.connect(dest);

      dest.stream.getAudioTracks().forEach(t => audioTracks.push(t));
    } else if (hasSystemAudio) {
      displayAudioTracks.forEach(t => audioTracks.push(t));
    } else if (mic) {
      mic.getAudioTracks().forEach(t => audioTracks.push(t));
    }

    const tracks = [videoTrack, ...audioTracks];
    return new MediaStream(tracks);
  }

  function getAudioOnlyStream() {
    // Return audio-only stream for transcription
    if (!combinedStream) return null;
    const audioTracks = combinedStream.getAudioTracks();
    if (audioTracks.length === 0) return null;
    return new MediaStream(audioTracks);
  }

  function startRecording() {
    if (!combinedStream) throw new Error('请先调用 startCapture');

    chunks = [];
    recordingBlob = null;

    const mimeType = getSupportedMimeType();
    mediaRecorder = new MediaRecorder(combinedStream, {
      mimeType,
      videoBitsPerSecond: 2500000
    });

    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        chunks.push(e.data);
        if (onDataAvailable) onDataAvailable(e.data);
      }
    };

    mediaRecorder.onstop = () => {
      recordingBlob = new Blob(chunks, { type: mimeType });
      if (onStop) onStop(recordingBlob);
    };

    // Handle stream ending (user clicks "Stop sharing" in browser UI)
    const videoTrack = combinedStream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        if (mediaRecorder.state !== 'inactive') {
          stopRecording();
        }
      };
    }

    startTime = Date.now();
    mediaRecorder.start(1000); // 1s chunks
  }

  function pauseRecording() {
    if (mediaRecorder && mediaRecorder.state === 'recording') {
      mediaRecorder.pause();
    }
  }

  function resumeRecording() {
    if (mediaRecorder && mediaRecorder.state === 'paused') {
      mediaRecorder.resume();
    }
  }

  function stopRecording() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }
    stopAllStreams();
  }

  function stopAllStreams() {
    if (displayStream) {
      displayStream.getTracks().forEach(t => t.stop());
      displayStream = null;
    }
    if (micStream) {
      micStream.getTracks().forEach(t => t.stop());
      micStream = null;
    }
    if (audioContext) {
      audioContext.close().catch(() => {});
      audioContext = null;
    }
    combinedStream = null;
  }

  function getState() {
    if (!mediaRecorder) return 'inactive';
    return mediaRecorder.state; // 'recording', 'paused', 'inactive'
  }

  function getElapsed() {
    if (!startTime) return 0;
    return Date.now() - startTime;
  }

  function getBlob() {
    return recordingBlob;
  }

  function getCurrentSize() {
    let size = 0;
    chunks.forEach(c => size += c.size);
    return size;
  }

  function getSupportedMimeType() {
    const types = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm;codecs=h264,opus',
      'video/webm',
      'video/mp4'
    ];
    for (const t of types) {
      if (MediaRecorder.isTypeSupported(t)) return t;
    }
    return 'video/webm';
  }

  function setCallbacks(cbs) {
    if (cbs.onDataAvailable) onDataAvailable = cbs.onDataAvailable;
    if (cbs.onStop) onStop = cbs.onStop;
  }

  // Check browser support
  function checkSupport() {
    const issues = [];
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      issues.push('浏览器不支持屏幕捕获 (getDisplayMedia)');
    }
    if (typeof MediaRecorder === 'undefined') {
      issues.push('浏览器不支持录制 (MediaRecorder)');
    }
    if (!window.AudioContext && !window.webkitAudioContext) {
      issues.push('浏览器不支持音频处理 (AudioContext)');
    }
    return issues;
  }

  return {
    startCapture,
    startRecording,
    pauseRecording,
    resumeRecording,
    stopRecording,
    getState,
    getElapsed,
    getBlob,
    getCurrentSize,
    setCallbacks,
    checkSupport,
    getAudioOnlyStream
  };
})();
