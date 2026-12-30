#Requires -Version 7.4
# 只启动临时目录中的 Electron 副本，不复制原程序的 resources、个人配置和 data。
param(
    [Parameter(Mandatory)][string]$ElectronExe,
    [switch]$Full
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw '需要 Windows 桌面环境' }
$exe = Get-Item -LiteralPath $ElectronExe
if ($exe.Extension -ne '.exe' -or $exe.LinkType) { throw '请选择可信 Electron 运行时的实际 exe 文件' }
$repo = Split-Path -Parent $PSScriptRoot
$runtime = $exe.DirectoryName
$modes = @('atelier','review-162','house','growth','review-141','skills','agency')
if ($Full) {
    $modes += @('priority','review-110','review-071','review-070','review-069','review-068','review-067',
        'review-065','review-064','review-063','review-062','review-061','review-060','review-059','review-058',
        'review-056','review-053','review-052','review-051','review-050','review-049','review-047','review-046',
        'review-044','pending-reminder','background-reminder','same-art','paused-art','quota','web-cancel','pet-note','default')
}
$files = @('chrome_100_percent.pak','chrome_200_percent.pak','d3dcompiler_47.dll','ffmpeg.dll','icudtl.dat',
    'libEGL.dll','libGLESv2.dll','resources.pak','snapshot_blob.bin','v8_context_snapshot.bin',
    'vk_swiftshader.dll','vk_swiftshader_icd.json','vulkan-1.dll','locales\zh-CN.pak','locales\en-US.pak')
$temp = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path
$prefix = 'ai-child-check-' + [guid]::NewGuid().ToString('N')
$base = Join-Path $temp $prefix
New-Item -ItemType Directory -Path $base | Out-Null
function Remove-ChildCheckDirectory([string]$Path) {
    $resolved = (Resolve-Path -LiteralPath $Path).Path
    # 主进程退出后，渲染进程和 GPU 进程可能还在收尾。只等待本次副本，不终止其他进程。
    $exitChecks = 150
    for ($i = 0; $i -le $exitChecks; $i++) {
        $busy = Get-Process -Name ChildCheck -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($Path + '\') }
        if (-not $busy -or $i -eq $exitChecks) { break }
        Start-Sleep -Milliseconds 100
    }
    if ($base -cne (Join-Path $temp $prefix) -or $resolved -cne $Path -or
        ($resolved -cne $base -and (Split-Path -Parent $resolved) -cne $base) -or $busy -or
        (Get-Item -LiteralPath $base).LinkType -or (Get-Item -LiteralPath $Path).LinkType -or
        (Get-ChildItem -LiteralPath $Path -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1)) {
        throw "检测到路径变化、链接或运行中的进程，保留本次测试目录 $Path"
    }
    Remove-Item -LiteralPath $Path -Recurse -Force
}
try {
    $pkg = Join-Path $base 'tested.asar'
    node (Join-Path $PSScriptRoot 'app-asar.cjs') pack $pkg
    if ($LASTEXITCODE -ne 0) { throw '打包失败' }
    foreach ($mode in $modes) {
        $dir = Join-Path $base $mode
        $app = Join-Path $dir 'resources\app'
        New-Item -ItemType Directory -Path $app,"$dir\data","$dir\locales","$dir\temp" | Out-Null
        Copy-Item -LiteralPath $exe.FullName -Destination "$dir\ChildCheck.exe"
        foreach ($name in $files) {
            $src = Join-Path $runtime $name
            if (Test-Path -LiteralPath $src -PathType Leaf) { Copy-Item -LiteralPath $src -Destination (Join-Path $dir $name) }
        }
        Copy-Item -LiteralPath "$repo\tests\desktop-review.cjs" -Destination "$app\probe.cjs"
        Set-Content -LiteralPath "$app\package.json" -Encoding utf8 -Value '{"name":"child-check","version":"1.0.0","main":"start.cjs"}'
        Set-Content -LiteralPath "$app\start.cjs" -Encoding utf8 -Value "require('node:fs').writeFileSync('runtime.txt',process.versions.electron);require('./probe.cjs');"
        $envForTest = @{ TEMP="$dir\temp"; TMP="$dir\temp"; CHILD_TEST_PACKAGE=$pkg; CHILD_TEST_AUDIT_MODE=$mode
            CHILD_TEST_REMINDER=$null; CHILD_TEST_PLAN=$null; CHILD_TEST_DOC=$null; CHILD_TEST_PNG=$null
            CHILD_TEST_TIMED_TEXT=$null; AI_CHILD_PROACTIVE_MS=$null; ELECTRON_RUN_AS_NODE=$null; NODE_OPTIONS=$null }
        if ($mode -eq 'default') {
            # 让打包后的文件选择器实际走一次 ASAR 内的 Windows 文档解析脚本。
            $doc = Join-Path $dir 'sample.docx'
            $zip = [IO.Compression.ZipFile]::Open($doc, 'Create')
            try {
                $writer = [IO.StreamWriter]::new($zip.CreateEntry('word/document.xml').Open())
                try { $writer.Write('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>文档内的燕子</w:t></w:r></w:p></w:body></w:document>') }
                finally { $writer.Dispose() }
            } finally { $zip.Dispose() }
            $envForTest.CHILD_TEST_DOC = $doc
        }
        if ($mode -eq 'background-reminder') { $envForTest.CHILD_TEST_REMINDER='1' }
        if ($mode -in 'default','background-reminder') { $envForTest.CHILD_TEST_AUDIT_MODE=$null }
        $process = Start-Process -FilePath "$dir\ChildCheck.exe" -WorkingDirectory $dir -PassThru -WindowStyle Hidden -Environment $envForTest -RedirectStandardOutput "$dir\out.txt" -RedirectStandardError "$dir\err.txt"
        if (-not $process.WaitForExit(90000)) { throw "场景 $mode 超时" }
        if (-not (Test-Path -LiteralPath "$dir\result.json")) {
            Get-Content -LiteralPath "$dir\err.txt" -Tail 5
            throw "$mode 未产生测试结果"
        }
        $result = Get-Content -LiteralPath "$dir\result.json" -Raw | ConvertFrom-Json -AsHashtable
        if ($process.ExitCode -ne 0 -or $result.error) { throw "$mode 测试失败 $($result.error)" }
        if ($mode -eq $modes[0]) { "Electron " + (Get-Content -LiteralPath "$dir\runtime.txt" -Raw) }
        Remove-ChildCheckDirectory $dir
        "通过 $mode"
    }
    "共通过 $($modes.Count) 个场景"
} finally {
    try { Remove-ChildCheckDirectory $base }
    catch { Write-Warning "未清理完本次测试目录 $base"; throw }
}
