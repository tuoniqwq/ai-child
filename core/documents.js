const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const DOCUMENT_EXTENSIONS = Object.freeze([
  '.docx', '.docm', '.dotx', '.dotm', '.xlsx', '.xlsm', '.xltx', '.xltm',
  '.pptx', '.pptm', '.ppsx', '.ppsm', '.potx', '.potm', '.odt', '.ods', '.odp',
  '.ott', '.ots', '.otp', '.epub', '.rtf', '.pdf'
]);
const isDocument = name => DOCUMENT_EXTENSIONS.includes(path.extname(String(name || '')).toLowerCase());
let readerScript;

// The reader lives inside app.asar. PowerShell cannot open an ASAR member as a script file.
// Only the bundled script goes to stdin. The selected filename is passed as data.
async function extractDocument(filePath, limit = 8000) {
  if (!isDocument(filePath)) throw new Error('不支持这种文档格式');
  if (process.platform !== 'win32') throw new Error('文档读取需要 Windows 系统组件');
  const chars = Math.max(1, Math.min(320000, Math.trunc(Number(limit)) || 8000));
  readerScript ||= await fs.promises.readFile(path.join(__dirname, 'documents.ps1'), 'utf8');
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    const cmd = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); & ([scriptblock]::Create([Console]::In.ReadToEnd()))';
    const child = execFile(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', cmd], {
      env: { ...process.env, AI_CHILD_DOCUMENT: path.resolve(filePath), AI_CHILD_CHARS: String(chars) },
      windowsHide: true, timeout: 45000,
      // PowerShell 的 JSON 最多为每个 UTF-16 码元输出 6 个转义字符。
      maxBuffer: Math.max(1024 * 1024, chars * 6 + 4096), encoding: 'utf8'
    }, (err, stdout) => {
      if (err) return reject(new Error(err.killed ? '本机文档解析超时' : '无法运行 Windows 文档读取组件'));
      try {
        const result = JSON.parse(stdout.trim());
        if (result.error) throw new Error(result.error);
        if (typeof result.content !== 'string' || !result.content.trim()) throw new Error('文档没有可读文字');
        resolve({ content: result.content, truncated: result.truncated === true });
      } catch (e) { reject(e instanceof SyntaxError ? new Error('Windows 文档组件返回了无法识别的结果') : e); }
    });
    child.stdin.on('error', () => {}); // launch failure or timeout is reported by execFile's callback
    child.stdin.end(readerScript, 'utf8');
  });
}

module.exports = { DOCUMENT_EXTENSIONS, isDocument, extractDocument };
