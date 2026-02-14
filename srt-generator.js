/* srt-generator.js - SRT subtitle and TXT text file generator */
const SrtGenerator = (() => {

  function formatTime(ms) {
    if (ms < 0) ms = 0;
    const totalSec = Math.floor(ms / 1000);
    const hours = Math.floor(totalSec / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    const millis = Math.floor(ms % 1000);
    return (
      String(hours).padStart(2, '0') + ':' +
      String(minutes).padStart(2, '0') + ':' +
      String(seconds).padStart(2, '0') + ',' +
      String(millis).padStart(3, '0')
    );
  }

  function generateSRT(segments) {
    if (!segments || segments.length === 0) return '';
    return segments.map((seg, i) => {
      const num = i + 1;
      const start = formatTime(seg.startTime);
      const end = formatTime(seg.endTime);
      return `${num}\n${start} --> ${end}\n${seg.text}`;
    }).join('\n\n') + '\n';
  }

  function generateTXT(segments) {
    if (!segments || segments.length === 0) return '';
    return segments.map(seg => seg.text).join('\n') + '\n';
  }

  function downloadFile(content, filename, mimeType) {
    const BOM = '\uFEFF'; // UTF-8 BOM for better Chinese support in editors
    const blob = new Blob([BOM + content], { type: mimeType + ';charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function downloadSRT(segments, basename) {
    const content = generateSRT(segments);
    if (!content) return;
    const filename = (basename || makeBasename()) + '.srt';
    downloadFile(content, filename, 'text/plain');
  }

  function downloadTXT(segments, basename) {
    const content = generateTXT(segments);
    if (!content) return;
    const filename = (basename || makeBasename()) + '.txt';
    downloadFile(content, filename, 'text/plain');
  }

  function makeBasename() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `transcript_${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}`;
  }

  return {
    generateSRT,
    generateTXT,
    downloadSRT,
    downloadTXT,
    downloadFile,
    formatTime
  };
})();
