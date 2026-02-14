# Screen Scribe - 项目文档

## 概述

Screen Scribe 是一个轻量级浏览器端录屏转写工具，基于 PWA 架构，使用 Azure Speech Service 实现语音转文字。支持实时字幕显示和录后精确转写，输出 SRT 字幕文件和 TXT 文本文件。

- **零构建依赖**: 纯 vanilla JavaScript，无 npm/webpack/框架
- **单一外部依赖**: Azure Speech SDK browser bundle（本地存放于 `lib/`）
- **暗色主题**: `#0f1119` 背景、`#6c63ff` 主色调、monospace 字体
- **PWA 支持**: Service Worker 离线缓存、manifest.json

---

## 文件结构

```
screen-scribe/
├── index.html              # 主页面 UI（175 行）
├── style.css               # 暗色主题样式（361 行）
├── app.js                  # 主控制器 - UI 状态管理、事件绑定（509 行）
├── recorder.js             # 录屏引擎 - getDisplayMedia/MediaRecorder（244 行）
├── transcriber.js          # 语音转文字引擎 - Azure Speech SDK 封装（363 行）
├── srt-generator.js        # SRT/TXT 文件生成器（75 行）
├── storage.js              # IndexedDB 历史记录管理（105 行）
├── sw.js                   # Service Worker 离线缓存（33 行）
├── manifest.json           # PWA 配置
├── .gitignore
├── CLAUDE.md               # 本文档
└── lib/
    └── speech-sdk.min.js   # Azure Speech SDK 浏览器版（~434KB, 来自 jsdelivr CDN）
```

---

## 核心数据流

```
┌─────────────────────────────────────────────────────────┐
│                    录屏 + 转写流程                        │
│                                                          │
│  getDisplayMedia ──┐                                     │
│  (屏幕+系统音频)    ├──► MediaRecorder ──► .webm 视频文件  │
│  getUserMedia ─────┘    (录制视频)                        │
│  (麦克风，可选)                                           │
│                                                          │
│  音频轨道 ──► AudioContext ──► ScriptProcessor            │
│              (16kHz 采样)      (PCM 提取)                 │
│                    │                                      │
│                    ▼                                      │
│           PushAudioInputStream                           │
│           (16kHz, 16-bit, mono)                          │
│                    │                                      │
│                    ▼                                      │
│         Azure Speech SDK                                 │
│    (continuous recognition)                              │
│           │              │                               │
│     recognizing      recognized                         │
│     (实时中间结果)    (最终确认结果)                       │
│           │              │                               │
│           ▼              ▼                               │
│     实时字幕显示    segments[] 收集                       │
│     (灰色斜体)     (带时间戳)                             │
│                          │                               │
│                          ▼                               │
│                   自动下载 SRT + TXT                      │
└─────────────────────────────────────────────────────────┘
```

---

## 各模块详解

### index.html

主页面 UI 结构，加载顺序：`speech-sdk.min.js` → `storage.js` → `srt-generator.js` → `recorder.js` → `transcriber.js` → `app.js`

**UI 区域:**
- **设置面板** (`<details id="settingsPanel">`): Speech Key、Region、Cloud Env、Custom Domain、测试连接按钮
- **录制设置**: 音频源复选框（系统声音/麦克风/实时转写）、语言选择
- **录制控制**: 开始/暂停/停止按钮
- **录制状态**: 红点动画 + 计时器 + 文件大小
- **实时字幕覆盖层** (`#subtitleOverlay`): 半透明黑底，interim（灰色斜体）+ final（白色）
- **视频预览** (`#previewSection`): video 标签 + 下载/重新转写按钮
- **转写进度** (`#retranscribeProgress`): 进度条 + 状态文字
- **转写结果** (`#resultSection`): 文字显示区 + 导出 SRT/TXT/复制按钮
- **历史记录**: 可展开列表，支持 SRT/TXT 导出和删除

### app.js - 主控制器

IIFE 模块，协调所有子模块，管理 UI 状态。

**关键状态变量:**
- `currentSegments[]` - 当前录制的转写片段数组
- `currentVideoBlob` - 当前录制的视频 Blob
- `currentBasename` - 文件名前缀，格式 `rec_YYYYMMDD_HHmmss`
- `timerInterval` - 录制计时器

**关键函数:**
- `init()` - 检查浏览器支持、加载设置、注册 SW、绑定事件、渲染历史
- `getSettings()` → `{key, region, cloud, customDomain, lang}`
- `handleStart()` - 启动录屏 + 可选启动实时转写
- `handlePause()` - 暂停/恢复录制
- `handleStop()` - 停止录制和转写
- `onRecordingStop(blob)` - 录制结束回调：预览视频、自动下载 SRT+TXT、保存历史
- `handleRetranscribe()` - 对已录制视频重新做精确转写
- `handleExportSRT/TXT/CopyText()` - 手动导出

**设置存储** (localStorage):
- `ss_speechKey` - Azure Speech 密钥
- `ss_speechRegion` - 区域代码
- `ss_cloudEnv` - 云环境 (`china` / `global`)
- `ss_customDomain` - 自定义域名

**暴露给全局** (供 HTML onclick 调用):
- `App.exportHistorySRT(id)`
- `App.exportHistoryTXT(id)`
- `App.deleteHistory(id)`

### recorder.js - 录屏引擎

IIFE 模块，封装 `getDisplayMedia`、`getUserMedia`、`MediaRecorder`。

**关键函数:**
- `startCapture({systemAudio, microphone})` - 获取屏幕和音频流
  - 系统音频: `getDisplayMedia` 的 `audio: true` 选项
  - 麦克风: 单独 `getUserMedia`
  - 返回 `{displayStream, micStream, combinedStream, audioStream}`
- `buildCombinedStream(display, mic)` - 混合系统音频+麦克风
  - 使用 `AudioContext.createMediaStreamDestination()` 混合两路音频
  - 合并视频轨道和混合音频轨道
- `startRecording()` - 创建 MediaRecorder，1 秒分段录制
  - 编码优先级: VP9 > VP8 > H264 > webm fallback
  - 视频码率: 2.5Mbps
  - 监听 `videoTrack.onended` 处理用户点击浏览器"停止共享"
- `pauseRecording()` / `resumeRecording()` / `stopRecording()`
- `getAudioOnlyStream()` - 提取纯音频流供转写使用
- `checkSupport()` - 检查浏览器 API 支持

### transcriber.js - Azure Speech SDK 封装

IIFE 模块，最核心的转写引擎。

**端点构建逻辑 (`buildEndpoint`):**
```
自定义域名 (e.g. sptest4):
  → wss://sptest4.cognitiveservices.azure.cn/stt/speech/recognition/conversation/cognitiveservices/v1
  注意: 自定义域名路径有 /stt/ 前缀

Azure China 区域端点:
  → wss://{region}.stt.speech.azure.cn/speech/recognition/conversation/cognitiveservices/v1

Azure Global 区域端点:
  → wss://{region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1
```

**实时转写 (`startRealtime`):**
1. 创建 `AudioContext` (16kHz 采样率)
2. `createMediaStreamSource` 接入音频流
3. `ScriptProcessorNode` (bufferSize=4096) 提取 float32 PCM
4. `float32ToInt16` 转换为 16-bit PCM
5. 写入 `PushAudioInputStream` 推送给 SDK
6. `SpeechRecognizer.startContinuousRecognitionAsync`
7. `recognizing` 事件 → `onInterim` 回调 (中间结果)
8. `recognized` 事件 → `onFinal` 回调 (最终结果，含时间戳)
   - `offset` 和 `duration` 单位是 100ns ticks，除以 10000 转 ms

**录后转写 (`transcribeBlob`):**
1. `blob.arrayBuffer()` → `AudioContext.decodeAudioData` 解码音频
2. 提取 channel 0 的 float32 数据 → 转 int16 PCM
3. 分块 (1秒/块) 推入 `PushAudioInputStream`，更新进度 (0~50%)
4. 关闭 stream → SDK 开始识别，通过 `recognized` 事件收集结果 (50~100%)
5. `sessionStopped` 事件触发 → resolve segments

**连接测试 (`testConnection`):**
- 推送 1 秒静音数据
- 如果 `sessionStarted` 触发 → 连接成功
- 如果 `canceled` 且 `EndOfStream` → 也算成功（静音被正常处理）
- 10 秒超时

### srt-generator.js - 字幕/文本生成器

**SRT 格式:**
```
1
00:00:01,500 --> 00:00:04,200
第一句话的内容

2
00:00:04,500 --> 00:00:07,800
第二句话的内容
```

**关键细节:**
- UTF-8 BOM (`\uFEFF`) 确保中文在各编辑器正确显示
- `formatTime(ms)` → `HH:MM:SS,mmm` 格式
- 下载通过创建临时 `<a>` 标签触发

### storage.js - IndexedDB 存储

**数据库:** `screen-scribe-db`, version 1
**Object Store:** `recordings` (keyPath: `id`, autoIncrement)
**索引:** `date`

**存储结构:**
```javascript
{
  id: auto,
  date: ISO string,
  duration: ms,
  size: bytes,
  segmentCount: number,
  previewText: string (前3段前100字),
  segments: [{text, startTime, endTime, index}, ...],
  videoBlob: Blob | null
}
```

### sw.js - Service Worker

Cache-first 策略，缓存所有静态资源。版本号 `screen-scribe-v1`，升级时清理旧缓存。

---

## Azure Speech Service 配置

**当前使用的资源:**
- 云环境: Azure China (世纪互联)
- 区域: China East 2 (`chinaeast2`)
- 自定义域名: `sptest4` → `sptest4.cognitiveservices.azure.cn`
- SDK 认证: `SpeechConfig.fromEndpoint(url, key)` 方式

**自定义域名 vs 区域端点:**
- 启用自定义域名后，区域端点的直接 key 认证可能返回 401
- SDK 通过 `fromEndpoint` + key 可自动处理认证，无需手动获取 token
- 自定义域名的 WebSocket 路径多一层 `/stt/` 前缀

**支持的语言:**
- `zh-CN` (中文普通话)
- `en-US` (English)
- `ja-JP` (日本語)
- `ko-KR` (한국어)
- `zh-HK` (粤语)

---

## 运行方式

```bash
# 本地 HTTP 服务器 (任选其一)
python -m http.server 8080
# 或
npx http-server -p 8080

# 浏览器打开
http://localhost:8080
```

需要 HTTPS 或 localhost 才能使用 `getDisplayMedia`。推荐 Edge 或 Chrome。

---

## 已知限制

- `ScriptProcessorNode` 已被标记为 deprecated，未来可能需要迁移到 `AudioWorklet`
- 系统音频捕获需要用户在浏览器弹窗中手动勾选"共享系统音频"
- `.webm` 格式兼容性不如 `.mp4`，部分播放器可能不支持
- IndexedDB 存储大视频 Blob 可能消耗较多磁盘空间
- 无网络时录屏正常但转写不可用

---

## 可能的改进方向

- [ ] 迁移 `ScriptProcessorNode` 到 `AudioWorklet`
- [ ] 支持 WebM 转 MP4 (使用 ffmpeg.wasm)
- [ ] 添加字幕样式自定义（字体大小、颜色、位置）
- [ ] 支持更多语言
- [ ] 添加说话人识别 (speaker diarization)
- [ ] 断网重连自动恢复转写
- [ ] 历史记录搜索和筛选
- [ ] GitHub Pages 部署（需处理 Speech SDK 大小）
- [ ] 录制区域选择（全屏/窗口/标签页）的 UI 提示优化
- [ ] 添加快捷键支持（开始/暂停/停止）
