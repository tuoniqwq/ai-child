$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$file = $env:AI_CHILD_DOCUMENT
$limit = [int]$env:AI_CHILD_CHARS
$out = [Text.StringBuilder]::new()
$state = @{ Truncated = $false; Inflated = 0 }

function Add-Text([string]$value) {
    $space = $limit - $out.Length
    if ($value.Length -gt $space) { $state.Truncated = $true }
    if ($space -gt 0) { [void]$out.Append($value, 0, [Math]::Min($space, $value.Length)) }
}

function Add-Line([string]$value) {
    if ([string]::IsNullOrWhiteSpace($value)) { return }
    if ($out.Length) { Add-Text "`n" }
    Add-Text $value
}

function Read-Part([string]$name) {
    $entry = $zip.GetEntry($name)
    if (!$entry) { throw "文档缺少内容页 $name" }
    if ($entry.Length -gt 8MB -or ($state.Inflated + $entry.Length) -gt 32MB) { throw '文档解压后的文字部分过大' }
    $stream = $entry.Open()
    try {
        $bytes = [byte[]]::new([int]$entry.Length)
        $pos = 0
        while ($pos -lt $bytes.Length) {
            $n = $stream.Read($bytes, $pos, $bytes.Length - $pos)
            if (!$n) { throw '文档内容页不完整' }
            $pos += $n
        }
        if ($stream.ReadByte() -ne -1) { throw '文档解压大小与目录不符' }
        $state.Inflated += $bytes.Length
    } finally { $stream.Dispose() }
    $settings = [Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [Xml.DtdProcessing]::Ignore
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 8MB
    $memory = [IO.MemoryStream]::new($bytes, $false)
    $reader = [Xml.XmlReader]::Create($memory, $settings)
    try {
        $doc = [Xml.XmlDocument]::new()
        $doc.XmlResolver = $null
        $doc.Load($reader)
        return ,$doc
    } finally { $reader.Dispose(); $memory.Dispose() }
}

function Resolve-Part([string]$source, [string]$target) {
    # Resolve only a ZIP entry name. No URL or filesystem access is performed here.
    $base = [Uri]::new('https://package.invalid/' + $source)
    $u = [Uri]::new($base, $target)
    if ($u.Scheme -ne $base.Scheme -or $u.Host -ne $base.Host) { throw '文档内容页指向外部位置' }
    return [Uri]::UnescapeDataString($u.AbsolutePath.TrimStart('/'))
}

function Get-OfficeParts([string]$source, [string]$nodeName) {
    $doc = Read-Part $source
    $relName = ($source -replace '/([^/]+)$','/_rels/$1.rels')
    $rels = Read-Part $relName
    $map = [Collections.Generic.Dictionary[string,string]]::new()
    foreach ($rel in $rels.DocumentElement.ChildNodes) {
        if ($rel.NodeType -eq 'Element' -and $rel.GetAttribute('TargetMode') -ne 'External') {
            $map[$rel.GetAttribute('Id')] = $rel.GetAttribute('Target')
        }
    }
    foreach ($node in $doc.SelectNodes("//*[local-name()='$nodeName']")) {
        $id = $node.SelectSingleNode("@*[local-name()='id' and namespace-uri()!='']")
        if ($id -and $map.ContainsKey($id.Value)) {
            [pscustomobject]@{ Name = $node.GetAttribute('name'); Part = (Resolve-Part $source $map[$id.Value]) }
        }
    }
}

function Read-Paragraphs($doc) {
    foreach ($p in $doc.SelectNodes("//*[local-name()='p']")) {
        if ($state.Truncated) { break }
        $s = [Text.StringBuilder]::new()
        foreach ($node in $p.SelectNodes(".//*[local-name()='t' or local-name()='tab' or local-name()='br' or local-name()='cr']")) {
            switch ($node.LocalName) {
                't' { [void]$s.Append($node.InnerText) }
                'tab' { [void]$s.Append("`t") }
                default { [void]$s.Append("`n") }
            }
        }
        Add-Line $s.ToString()
    }
}

function Read-Sheets {
    $shared = [Collections.Generic.List[string]]::new()
    if ($zip.GetEntry('xl/sharedStrings.xml')) {
        $doc = Read-Part 'xl/sharedStrings.xml'
        foreach ($item in $doc.DocumentElement.SelectNodes("*[local-name()='si']")) {
            $shared.Add(($item.SelectNodes("*[local-name()='t'] | *[local-name()='r']/*[local-name()='t']").InnerText -join ''))
        }
    }
    foreach ($sheet in (Get-OfficeParts 'xl/workbook.xml' 'sheet')) {
        if ($state.Truncated) { break }
        $doc = Read-Part $sheet.Part
        $headerPending = $true
        foreach ($row in $doc.SelectNodes("//*[local-name()='sheetData']/*[local-name()='row']")) {
            $cells = [Collections.Generic.List[string]]::new()
            foreach ($cell in $row.SelectNodes("*[local-name()='c']")) {
                $value = $cell.SelectSingleNode("*[local-name()='v']").InnerText
                $type = $cell.GetAttribute('t')
                if ($type -eq 's') {
                    $index = 0
                    if (![int]::TryParse($value, [ref]$index) -or $index -lt 0 -or $index -ge $shared.Count) { throw '表格的共享文字索引无效' }
                    $value = $shared[$index]
                } elseif ($type -eq 'inlineStr') {
                    $value = $cell.SelectNodes("*[local-name()='is']//*[local-name()='t']").InnerText -join ''
                } elseif ($type -eq 'b') { $value = if ($value -eq '1') { 'TRUE' } else { 'FALSE' } }
                if (!$value) {
                    $formula = $cell.SelectSingleNode("*[local-name()='f']").InnerText
                    if ($formula) { $value = '=' + $formula }
                }
                if ($value) { $cells.Add(($cell.GetAttribute('r') + ' ' + $value).Trim()) }
            }
            if ($cells.Count) {
                if ($headerPending) { Add-Line $sheet.Name; $headerPending = $false }
                Add-Line ($cells -join "`t")
            }
            if ($state.Truncated) { break }
        }
    }
}

function Read-Book {
    $container = Read-Part 'META-INF/container.xml'
    $opf = $container.SelectSingleNode("//*[local-name()='rootfile']").GetAttribute('full-path')
    $doc = Read-Part $opf
    $map = [Collections.Generic.Dictionary[string,string]]::new()
    foreach ($item in $doc.SelectNodes("//*[local-name()='manifest']/*[local-name()='item']")) {
        if ($item.GetAttribute('media-type') -in 'application/xhtml+xml','text/html') {
            $map[$item.GetAttribute('id')] = $item.GetAttribute('href')
        }
    }
    foreach ($ref in $doc.SelectNodes("//*[local-name()='spine']/*[local-name()='itemref']")) {
        $id = $ref.GetAttribute('idref')
        if (!$map.ContainsKey($id)) { continue }
        $page = Read-Part (Resolve-Part $opf $map[$id])
        $body = $page.SelectSingleNode("//*[local-name()='body']")
        if ($body) {
            foreach ($n in @($body.SelectNodes(".//*[local-name()='script' or local-name()='style']"))) { [void]$n.ParentNode.RemoveChild($n) }
            foreach ($n in $body.SelectNodes(".//*[local-name()='p' or local-name()='div' or local-name()='br' or local-name()='li' or starts-with(local-name(),'h')]")) {
                [void]$n.AppendChild($page.CreateTextNode("`n"))
            }
            Add-Line $body.InnerText.Trim()
        }
        if ($state.Truncated) { break }
    }
}

function Read-Package {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($file)
    try {
        if ($zip.Entries.Count -gt 6000) { throw '文档内部文件过多' }
        switch -Regex ($ext) {
            '^\.do[ct][xm]$' { Read-Paragraphs (Read-Part 'word/document.xml') }
            '^\.xl[st][xm]$' { Read-Sheets }
            '^\.p(pt|ps|ot)[xm]$' {
                foreach ($slide in (Get-OfficeParts 'ppt/presentation.xml' 'sldId')) {
                    if ($state.Truncated) { break }
                    Read-Paragraphs (Read-Part $slide.Part)
                }
            }
            '^\.epub$' { Read-Book }
            default {
                $doc = Read-Part 'content.xml'
                foreach ($p in $doc.SelectNodes("//*[local-name()='body']//*[local-name()='p' or local-name()='h']")) {
                    if ($state.Truncated) { break }
                    Add-Line $p.InnerText
                }
            }
        }
    } finally { $zip.Dispose() }
}

function Wait-Result($operation, [Type]$type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
    $task.GetAwaiter().GetResult()
}

function Read-Pdf {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
    $null = [Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]
    $null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
    $null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
    $methods = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Length -eq 1 }
    $asTask = $methods | Where-Object { $_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
    $asAction = $methods | Where-Object { !$_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
    $ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if (!$ocr) { throw '本机缺少可用的 Windows OCR 语言包' }
    $storage = Wait-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($file)) ([Windows.Storage.StorageFile])
    $pdf = Wait-Result ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($storage)) ([Windows.Data.Pdf.PdfDocument])
    $maxSide = [Math]::Min(1800, [Windows.Media.Ocr.OcrEngine]::MaxImageDimension)
    $pages = [Math]::Min(16, $pdf.PageCount)
    for ($i = 0; $i -lt $pages -and !$state.Truncated; $i++) {
        $page = $pdf.GetPage($i)
        $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
        try {
            $size = $page.Size
            $ratio = $maxSide / [Math]::Max(1, [Math]::Max($size.Width, $size.Height))
            $render = [Windows.Data.Pdf.PdfPageRenderOptions]::new()
            $render.DestinationWidth = [uint32][Math]::Max(1, [Math]::Round($size.Width * $ratio))
            $render.DestinationHeight = [uint32][Math]::Max(1, [Math]::Round($size.Height * $ratio))
            $op = $page.RenderToStreamAsync($stream, $render)
            $asAction.Invoke($null, @($op)).GetAwaiter().GetResult() | Out-Null
            $stream.Seek(0)
            $decoder = Wait-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
            $bitmap = Wait-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
            try {
                $result = Wait-Result ($ocr.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
                foreach ($line in $result.Lines) { Add-Line $line.Text }
            } finally { $bitmap.Dispose() }
        } finally { $stream.Dispose(); $page.Dispose() }
    }
    if ($pdf.PageCount -gt $pages) { $state.Truncated = $true }
}

function Read-Rtf {
    $stream = [IO.File]::OpenRead($file)
    try {
        if ($stream.Length -gt 8MB) { throw 'RTF 文件太大' }
        $latin = [Text.Encoding]::GetEncoding(28591)
        $rawReader = [IO.StreamReader]::new($stream, $latin, $false)
        try { $rtf = $rawReader.ReadToEnd() } finally { $rawReader.Dispose() }
    } finally { $stream.Dispose() }
    if (!$rtf.StartsWith('{\rtf')) { throw '文件不是有效的 RTF 文档' }
    # Parse text only. Embedded objects, images, metadata and field instructions are skipped.
    $token = [regex]'\\(?:([a-zA-Z]+)(-?\d{1,10})? ?|''([0-9a-fA-F]{2})|([\s\S]))|([{}])|([^\\{}\r\n]+)|[\r\n]'
    $stack = [Collections.Generic.Stack[object]]::new()
    $hidden = $false
    $uc = 1
    $fallback = 0
    $encoding = [Text.Encoding]::GetEncoding(1252)
    $bytes = [Collections.Generic.List[byte]]::new()
    $skipGroups = 'fonttbl','colortbl','stylesheet','info','pict','object','fldinst','filetbl','datastore','themedata','listtable','listoverridetable'
    $m = $token.Match($rtf)
    while ($m.Success -and !$state.Truncated) {
        $g = $m.Groups
        if ($g[3].Success -and !$hidden -and !$fallback) {
            $bytes.Add([Convert]::ToByte($g[3].Value,16))
            if ($bytes.Count -le 4 * $limit + 16) { $m = $m.NextMatch(); continue }
        }
        if ($bytes.Count) { Add-Text $encoding.GetString($bytes.ToArray()); $bytes.Clear() }
        if ($g[5].Value -eq '{') {
            if ($stack.Count -ge 256) { throw 'RTF 嵌套过深' }
            $stack.Push(@($hidden, $uc, $encoding))
        } elseif ($g[5].Value -eq '}') {
            if ($stack.Count) { $hidden, $uc, $encoding = $stack.Pop() }
            $fallback = 0
        } elseif ($g[4].Value -eq '*') { $hidden = $true }
        elseif ($g[1].Success) {
            $key = $g[1].Value
            if ($key -in $skipGroups) { $hidden = $true }
            elseif ($key -eq 'bin') {
                $end = [long]$m.Index + $m.Length + [long]$g[2].Value
                if ($end -lt ($m.Index + $m.Length) -or $end -gt $rtf.Length) { throw 'RTF 二进制数据长度无效' }
                $m = $token.Match($rtf,[int]$end); continue
            } elseif (!$hidden) {
                switch ($key) {
                    'ansicpg' { $encoding = [Text.Encoding]::GetEncoding([int]$g[2].Value) }
                    'uc' { $uc = [Math]::Max(0,[Math]::Min(255,[int]$g[2].Value)) }
                    'u' { Add-Text ([string][char](([int]$g[2].Value) -band 65535)); $fallback = $uc }
                    'par' { Add-Text ([string][char]10) }
                    'line' { Add-Text ([string][char]10) }
                    'tab' { Add-Text ([string][char]9) }
                    'cell' { Add-Text ([string][char]9) }
                    'row' { Add-Text ([string][char]10) }
                    'emdash' { Add-Text '—' }
                    'endash' { Add-Text '–' }
                }
            }
        } elseif (!$hidden) {
            $s = $g[6].Value
            if ($g[3].Success) { $s = ' ' } # Unicode fallback byte; normal hex runs were decoded above.
            if ($g[4].Value -in '\','{','}') { $s = $g[4].Value }
            if ($g[4].Value -eq '~') { $s = ' ' }
            $skip = [Math]::Min($fallback, $s.Length)
            $fallback -= $skip
            if ($s.Length -gt $skip) { Add-Text $encoding.GetString($latin.GetBytes($s.Substring($skip))) }
        }
        $m = $m.NextMatch()
    }
    if ($bytes.Count -and !$state.Truncated) { Add-Text $encoding.GetString($bytes.ToArray()) }
}

try {
    $ext = [IO.Path]::GetExtension($file).ToLowerInvariant()
    if ([IO.FileInfo]::new($file).Length -gt 64MB) { throw '本机文档读取上限是 64 MB' }
    switch ($ext) {
        '.pdf' { Read-Pdf }
        '.rtf' { Read-Rtf }
        default { Read-Package }
    }
    $content = $out.ToString().Trim()
    if (!$content.Length) { throw '文档没有可提取的文字，或前几页没有识别出文字' }
    if ([char]::IsHighSurrogate($content[$content.Length - 1])) { $content = $content.Substring(0, $content.Length - 1) }
    $response = @{ content = $content; truncated = [bool]$state.Truncated }
} catch {
    $response = @{ error = ('本机读取文档失败：' + $_.Exception.GetBaseException().Message) }
}
[Console]::WriteLine((ConvertTo-Json $response -Compress))
