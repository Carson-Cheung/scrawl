# Handwriting recognition helper for the Windows engine.
# Reads one JSON request per line on stdin and writes one JSON response per line on stdout.
# Runs on Windows PowerShell 5.1, which can project WinRT types; pwsh cannot.

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$stdin = New-Object System.IO.StreamReader ([Console]::OpenStandardInput()), $utf8
$stdout = New-Object System.IO.StreamWriter ([Console]::OpenStandardOutput()), $utf8
$stdout.AutoFlush = $true

function Write-Response($obj) {
  $stdout.WriteLine((ConvertTo-Json -InputObject $obj -Compress -Depth 4))
  $stdout.Flush()
}

function Wait-AsyncOperation($operation, [Type]$resultType) {
  $task = $script:asTaskMethod.MakeGenericMethod($resultType).Invoke($null, @($operation))
  $task.Wait() | Out-Null
  return $task.Result
}

function Get-LanguageNames([System.Globalization.CultureInfo]$culture) {
  $names = @()
  foreach ($n in @($culture.EnglishName, $culture.NativeName)) {
    # "English (United States)" -> "English"; recognizer names use their own region wording.
    $base = ($n -replace '\s*\(.*$', '').Trim()
    if ($base) { $names += $base }
  }
  return $names
}

function Select-Recognizer([string]$language) {
  if ($script:recognizers.Count -eq 0) { return $null }
  if (-not $language) { return $script:defaultRecognizer }
  if ($script:recognizerCache.ContainsKey($language)) { return $script:recognizerCache[$language] }

  $chosen = $null
  try {
    $culture = [System.Globalization.CultureInfo]::GetCultureInfo($language)
    $neutral = if ($culture.IsNeutralCulture) { $culture } else { $culture.Parent }
    $specific = if ($culture.IsNeutralCulture) { [System.Globalization.CultureInfo]::CreateSpecificCulture($language) } else { $culture }
    $langNames = Get-LanguageNames $neutral
    $regionNames = @()
    try {
      $region = New-Object System.Globalization.RegionInfo $specific.Name
      $regionNames = @($region.TwoLetterISORegionName, $region.EnglishName, $region.NativeName)
      # Recognizer names say "UK" where the ISO code is GB.
      if ($region.TwoLetterISORegionName -eq 'GB') { $regionNames += 'UK' }
    } catch { }

    $bestScore = 0
    foreach ($r in $script:recognizers) {
      $name = $r.Name
      $score = 0
      foreach ($l in $langNames) {
        if ($name.IndexOf($l, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $score = 10; break }
      }
      if ($score -eq 0) { continue }
      foreach ($rn in $regionNames) {
        if ($rn -and $name -match ('\b' + [regex]::Escape($rn) + '\b')) { $score += 5; break }
      }
      if ($r.Name -eq $script:defaultRecognizer.Name) { $score += 1 }
      if ($score -gt $bestScore) { $bestScore = $score; $chosen = $r }
    }
  } catch { }

  if (-not $chosen) { $chosen = $script:defaultRecognizer }
  $script:recognizerCache[$language] = $chosen
  return $chosen
}

function Get-Candidates($results) {
  $groups = New-Object System.Collections.Generic.List[object]
  foreach ($r in @($results | Sort-Object { $_.BoundingRect.X })) {
    $alts = @($r.GetTextCandidates())
    if ($alts.Count -gt 0) { $groups.Add($alts) }
  }
  if ($groups.Count -eq 0) { return }

  $out = New-Object System.Collections.Generic.List[string]
  $tops = [string[]]@($groups | ForEach-Object { $_[0] })
  $out.Add(($tops -join ' ').Trim())

  # Swap one group's alternate at a time, best ranks first.
  $maxAlt = ($groups | ForEach-Object { $_.Count } | Measure-Object -Maximum).Maximum
  for ($rank = 1; $rank -lt $maxAlt -and $out.Count -lt 5; $rank++) {
    for ($g = 0; $g -lt $groups.Count -and $out.Count -lt 5; $g++) {
      if ($rank -ge $groups[$g].Count) { continue }
      $parts = [string[]]$tops.Clone()
      $parts[$g] = $groups[$g][$rank]
      $text = ($parts -join ' ').Trim()
      if ($text -and -not $out.Contains($text)) { $out.Add($text) }
    }
  }
  return $out.ToArray()
}

function Invoke-Recognition($request) {
  $container = New-Object Windows.UI.Input.Inking.InkStrokeContainer
  $builder = New-Object Windows.UI.Input.Inking.InkStrokeBuilder
  $identity = [System.Numerics.Matrix3x2]::Identity
  $count = 0

  foreach ($s in @($request.strokes)) {
    if ($null -eq $s) { continue }
    $xs = @($s.x)
    $ys = @($s.y)
    $n = [Math]::Min($xs.Count, $ys.Count)
    if ($n -eq 0) { continue }
    $points = New-Object 'System.Collections.Generic.List[Windows.UI.Input.Inking.InkPoint]'
    for ($i = 0; $i -lt $n; $i++) {
      $pt = New-Object Windows.Foundation.Point ([double]$xs[$i]), ([double]$ys[$i])
      $points.Add((New-Object Windows.UI.Input.Inking.InkPoint $pt, ([single]0.5)))
    }
    # A dot (one point) needs a second point to form a stroke the recognizer accepts.
    if ($n -eq 1) {
      $pt = New-Object Windows.Foundation.Point (([double]$xs[0]) + 0.5), (([double]$ys[0]) + 0.5)
      $points.Add((New-Object Windows.UI.Input.Inking.InkPoint $pt, ([single]0.5)))
    }
    $container.AddStroke($builder.CreateStrokeFromInkPoints($points, $identity))
    $count++
  }
  if ($count -eq 0) { return }

  $recognizer = Select-Recognizer ([string]$request.language)
  if ($null -eq $recognizer) { throw 'No handwriting recognizers are installed.' }
  $script:recognizerContainer.SetDefaultRecognizer($recognizer)

  $operation = $script:recognizerContainer.RecognizeAsync($container, [Windows.UI.Input.Inking.InkRecognitionTarget]::All)
  $results = Wait-AsyncOperation $operation $script:resultListType
  return Get-Candidates $results
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.UI.Input.Inking.InkRecognizerContainer, Windows.UI.Input.Inking, ContentType = WindowsRuntime]
  $null = [Windows.UI.Input.Inking.InkStrokeContainer, Windows.UI.Input.Inking, ContentType = WindowsRuntime]
  $null = [Windows.UI.Input.Inking.InkStrokeBuilder, Windows.UI.Input.Inking, ContentType = WindowsRuntime]
  $null = [Windows.UI.Input.Inking.InkPoint, Windows.UI.Input.Inking, ContentType = WindowsRuntime]
  $null = [Windows.UI.Input.Inking.InkRecognitionResult, Windows.UI.Input.Inking, ContentType = WindowsRuntime]

  # AsTask has many overloads; pick the single-argument IAsyncOperation<T> one.
  $script:asTaskMethod = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  } | Select-Object -First 1
  if ($null -eq $script:asTaskMethod) { throw 'Could not find WindowsRuntimeSystemExtensions.AsTask.' }
  $script:resultListType = [System.Collections.Generic.IReadOnlyList[Windows.UI.Input.Inking.InkRecognitionResult]]

  $script:recognizerContainer = New-Object Windows.UI.Input.Inking.InkRecognizerContainer
  $script:recognizers = @($script:recognizerContainer.GetRecognizers())
  $script:defaultRecognizer = if ($script:recognizers.Count -gt 0) { $script:recognizers[0] } else { $null }
  $script:recognizerCache = @{}
} catch {
  Write-Response ([ordered]@{ ready = $false; error = $_.Exception.Message })
  exit 1
}

Write-Response ([ordered]@{ ready = $true; recognizers = [string[]]@($script:recognizers | ForEach-Object { $_.Name }) })

while ($true) {
  $line = $stdin.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }

  $id = $null
  try {
    $request = ConvertFrom-Json -InputObject $line
    if ($request -isnot [System.Management.Automation.PSCustomObject]) { throw 'Request must be a JSON object.' }
    if ($request.PSObject.Properties['id']) { $id = $request.id }
    if (-not $request.PSObject.Properties['strokes']) { throw 'Request is missing "strokes".' }
    if (-not $request.PSObject.Properties['language']) {
      $request | Add-Member -NotePropertyName language -NotePropertyValue ''
    }
    $candidates = [string[]]@(Invoke-Recognition $request)
    Write-Response ([ordered]@{ id = $id; candidates = $candidates })
  } catch {
    $e = $_.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    Write-Response ([ordered]@{ id = $id; error = $e.Message })
  }
}
exit 0
