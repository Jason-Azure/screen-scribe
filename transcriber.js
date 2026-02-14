/* transcriber.js - Azure Speech SDK wrapper for real-time & post transcription */
const Transcriber = (() => {
  let speechConfig = null;
  let recognizer = null;
  let pushStream = null;
  let audioContext = null;
  let processorNode = null;
  let sourceNode = null;
  let segments = [];
  let recordingStartTime = 0;
  let isRunning = false;

  // Callbacks
  let onInterim = null;
  let onFinal = null;
  let onError = null;
  let onStatusChange = null;

  function init(key, region, cloudEnv, language, customDomain) {
    if (!key) throw new Error('请配置 Azure Speech Key');
    if (typeof SpeechSDK === 'undefined') throw new Error('Speech SDK 未加载');

    const endpoint = buildEndpoint(region, cloudEnv, customDomain);
    console.log('[Transcriber] Using endpoint:', endpoint);
    speechConfig = SpeechSDK.SpeechConfig.fromEndpoint(new URL(endpoint), key);
    speechConfig.speechRecognitionLanguage = language || 'zh-CN';
    // Enable detailed results for better timestamps
    speechConfig.outputFormat = SpeechSDK.OutputFormat.Detailed;
    // Enable profanity (don't mask words)
    speechConfig.setProfanity(SpeechSDK.ProfanityOption.Raw);
  }

  function buildEndpoint(region, cloudEnv, customDomain) {
    // If custom domain is provided, use it (required when custom domain is enabled on the resource)
    if (customDomain) {
      const domain = customDomain.includes('.') ? customDomain :
        (cloudEnv === 'china'
          ? `${customDomain}.cognitiveservices.azure.cn`
          : `${customDomain}.cognitiveservices.azure.com`);
      return `wss://${domain}/stt/speech/recognition/conversation/cognitiveservices/v1`;
    }
    // Default regional endpoints
    if (cloudEnv === 'china') {
      return `wss://${region}.stt.speech.azure.cn/speech/recognition/conversation/cognitiveservices/v1`;
    }
    return `wss://${region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1`;
  }

  async function startRealtime(audioStream) {
    if (!speechConfig) throw new Error('请先调用 init() 初始化');
    if (!audioStream) throw new Error('没有可用的音频流');

    segments = [];
    recordingStartTime = Date.now();
    isRunning = true;

    // Create push stream for Speech SDK (16kHz, 16-bit, mono)
    const format = SpeechSDK.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1);
    pushStream = SpeechSDK.AudioInputStream.createPushStream(format);

    // Set up AudioContext to convert MediaStream to PCM
    audioContext = new AudioContext({ sampleRate: 16000 });
    sourceNode = audioContext.createMediaStreamSource(audioStream);

    // Use ScriptProcessorNode (deprecated but widely supported)
    const bufferSize = 4096;
    processorNode = audioContext.createScriptProcessor(bufferSize, 1, 1);

    processorNode.onaudioprocess = (e) => {
      if (!isRunning) return;
      const float32 = e.inputBuffer.getChannelData(0);
      const int16 = float32ToInt16(float32);
      pushStream.write(int16.buffer);
    };

    sourceNode.connect(processorNode);
    processorNode.connect(audioContext.destination);

    // Create recognizer with push stream
    const audioConfig = SpeechSDK.AudioConfig.fromStreamInput(pushStream);
    recognizer = new SpeechSDK.SpeechRecognizer(speechConfig, audioConfig);

    // Intermediate results (while speaking)
    recognizer.recognizing = (s, e) => {
      if (e.result.reason === SpeechSDK.ResultReason.RecognizingSpeech) {
        if (onInterim) onInterim(e.result.text);
      }
    };

    // Final results (after pause/sentence end)
    recognizer.recognized = (s, e) => {
      if (e.result.reason === SpeechSDK.ResultReason.RecognizedSpeech) {
        const text = e.result.text;
        if (!text) return;

        const offsetMs = e.result.offset / 10000; // offset is in 100ns ticks
        const durationMs = e.result.duration / 10000;

        const segment = {
          text,
          startTime: offsetMs,
          endTime: offsetMs + durationMs,
          index: segments.length
        };
        segments.push(segment);

        if (onFinal) onFinal(segment);
      }
    };

    recognizer.canceled = (s, e) => {
      if (e.reason === SpeechSDK.CancellationReason.Error) {
        const msg = `转写错误: ${e.errorDetails} (${e.errorCode})`;
        console.error(msg);
        if (onError) onError(msg);
      }
    };

    recognizer.sessionStopped = () => {
      if (onStatusChange) onStatusChange('stopped');
    };

    recognizer.sessionStarted = () => {
      if (onStatusChange) onStatusChange('started');
    };

    // Start continuous recognition
    return new Promise((resolve, reject) => {
      recognizer.startContinuousRecognitionAsync(
        () => {
          if (onStatusChange) onStatusChange('started');
          resolve();
        },
        (err) => {
          const msg = '启动转写失败: ' + err;
          if (onError) onError(msg);
          reject(new Error(msg));
        }
      );
    });
  }

  async function stopRealtime() {
    isRunning = false;

    if (processorNode) {
      processorNode.disconnect();
      processorNode = null;
    }
    if (sourceNode) {
      sourceNode.disconnect();
      sourceNode = null;
    }
    if (audioContext) {
      await audioContext.close().catch(() => {});
      audioContext = null;
    }
    if (pushStream) {
      pushStream.close();
      pushStream = null;
    }

    if (recognizer) {
      return new Promise((resolve) => {
        recognizer.stopContinuousRecognitionAsync(
          () => {
            recognizer.close();
            recognizer = null;
            resolve();
          },
          () => {
            recognizer.close();
            recognizer = null;
            resolve();
          }
        );
      });
    }
  }

  async function transcribeBlob(blob, progressCb) {
    if (!speechConfig) throw new Error('请先调用 init() 初始化');

    segments = [];

    // Decode audio from blob
    const arrayBuffer = await blob.arrayBuffer();
    const tempAudioCtx = new AudioContext({ sampleRate: 16000 });
    let audioBuffer;
    try {
      audioBuffer = await tempAudioCtx.decodeAudioData(arrayBuffer);
    } catch (err) {
      await tempAudioCtx.close();
      throw new Error('无法解码音频: ' + err.message);
    }
    await tempAudioCtx.close();

    // Convert to 16-bit PCM mono
    const float32 = audioBuffer.getChannelData(0);
    const int16 = float32ToInt16(float32);

    // Create push stream
    const format = SpeechSDK.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1);
    const stream = SpeechSDK.AudioInputStream.createPushStream(format);

    // Push data in chunks to show progress
    const chunkSize = 16000 * 2; // 1 second of 16-bit audio
    const totalChunks = Math.ceil(int16.byteLength / chunkSize);
    let pushedChunks = 0;

    for (let offset = 0; offset < int16.byteLength; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, int16.byteLength);
      const chunk = int16.buffer.slice(offset, end);
      stream.write(chunk);
      pushedChunks++;
      if (progressCb) progressCb(pushedChunks / totalChunks * 0.5);
    }
    stream.close();

    // Create recognizer
    const audioConfig = SpeechSDK.AudioConfig.fromStreamInput(stream);
    const rec = new SpeechSDK.SpeechRecognizer(speechConfig, audioConfig);

    return new Promise((resolve, reject) => {
      rec.recognized = (s, e) => {
        if (e.result.reason === SpeechSDK.ResultReason.RecognizedSpeech) {
          const text = e.result.text;
          if (!text) return;
          const offsetMs = e.result.offset / 10000;
          const durationMs = e.result.duration / 10000;
          segments.push({
            text,
            startTime: offsetMs,
            endTime: offsetMs + durationMs,
            index: segments.length
          });
          const audioDurationMs = audioBuffer.duration * 1000;
          const progress = 0.5 + (offsetMs / audioDurationMs) * 0.5;
          if (progressCb) progressCb(Math.min(progress, 0.99));
        }
      };

      rec.canceled = (s, e) => {
        if (e.reason === SpeechSDK.CancellationReason.Error) {
          rec.close();
          reject(new Error('转写错误: ' + e.errorDetails));
        }
      };

      rec.sessionStopped = () => {
        rec.close();
        if (progressCb) progressCb(1);
        resolve(segments);
      };

      rec.startContinuousRecognitionAsync(
        () => {},
        (err) => {
          rec.close();
          reject(new Error('启动转写失败: ' + err));
        }
      );
    });
  }

  function float32ToInt16(float32Array) {
    const int16 = new Int16Array(float32Array.length);
    for (let i = 0; i < float32Array.length; i++) {
      const s = Math.max(-1, Math.min(1, float32Array[i]));
      int16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
    }
    return int16;
  }

  function getSegments() {
    return segments.slice();
  }

  function clearSegments() {
    segments = [];
  }

  function setCallbacks(cbs) {
    if (cbs.onInterim) onInterim = cbs.onInterim;
    if (cbs.onFinal) onFinal = cbs.onFinal;
    if (cbs.onError) onError = cbs.onError;
    if (cbs.onStatusChange) onStatusChange = cbs.onStatusChange;
  }

  // Quick connection test
  async function testConnection(key, region, cloudEnv, customDomain) {
    const endpoint = buildEndpoint(region, cloudEnv, customDomain);
    try {
      const testConfig = SpeechSDK.SpeechConfig.fromEndpoint(new URL(endpoint), key);
      testConfig.speechRecognitionLanguage = 'zh-CN';

      // Create a short silent audio buffer
      const format = SpeechSDK.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1);
      const stream = SpeechSDK.AudioInputStream.createPushStream(format);
      const silence = new Int16Array(16000); // 1 second of silence
      stream.write(silence.buffer);
      stream.close();

      const audioConfig = SpeechSDK.AudioConfig.fromStreamInput(stream);
      const rec = new SpeechSDK.SpeechRecognizer(testConfig, audioConfig);

      return new Promise((resolve) => {
        const timeout = setTimeout(() => {
          try { rec.close(); } catch(e) {}
          resolve({ ok: false, error: '连接超时 (10s)' });
        }, 10000);

        rec.canceled = (s, e) => {
          clearTimeout(timeout);
          try { rec.close(); } catch(ex) {}
          if (e.reason === SpeechSDK.CancellationReason.Error) {
            resolve({ ok: false, error: e.errorDetails });
          } else {
            // EndOfStream cancellation is normal for silence - means connection worked
            resolve({ ok: true });
          }
        };

        rec.sessionStarted = () => {
          // If session starts, connection is good
          clearTimeout(timeout);
          setTimeout(() => {
            try {
              rec.stopContinuousRecognitionAsync(
                () => { try { rec.close(); } catch(ex) {} resolve({ ok: true }); },
                () => { try { rec.close(); } catch(ex) {} resolve({ ok: true }); }
              );
            } catch(ex) {
              resolve({ ok: true });
            }
          }, 500);
        };

        rec.startContinuousRecognitionAsync(
          () => {},
          (err) => {
            clearTimeout(timeout);
            try { rec.close(); } catch(ex) {}
            resolve({ ok: false, error: String(err) });
          }
        );
      });
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  return {
    init,
    startRealtime,
    stopRealtime,
    transcribeBlob,
    getSegments,
    clearSegments,
    setCallbacks,
    testConnection
  };
})();
