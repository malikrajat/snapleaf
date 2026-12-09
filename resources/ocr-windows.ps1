$ErrorActionPreference = 'Stop'
$outPath = $env:SNAPLEAF_OCR_OUT
$payload = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime]

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name.StartsWith('IAsyncOperation')
  })[0]
  if ($null -eq $asTaskGeneric) { throw 'Windows OCR interop is unavailable.' }

  function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
  }

  if ($env:SNAPLEAF_OCR_ACTION -eq 'languages') {
    $languages = @()
    foreach ($language in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
      $languages += @{ tag = $language.LanguageTag; name = $language.DisplayName }
    }
    $defaultTag = $null
    try {
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
      if ($null -ne $engine) { $defaultTag = $engine.RecognizerLanguage.LanguageTag }
    } catch { }
    $payload = @{ ok = $true; languages = $languages; defaultTag = $defaultTag }
  } else {
    $languageTag = $env:SNAPLEAF_OCR_LANGUAGE
    if ($languageTag) {
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($languageTag))
    } else {
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    }
    if ($null -eq $engine) {
      throw 'No Windows OCR engine is available for this language. Add the language in Windows Settings, install its OCR feature, then try again.'
    }

    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:SNAPLEAF_OCR_IMAGE)) ([Windows.Storage.StorageFile])
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

    $lines = @()
    foreach ($line in $result.Lines) { $lines += $line.Text }
    $payload = @{
      ok = $true
      language = $engine.RecognizerLanguage.LanguageTag
      languageName = $engine.RecognizerLanguage.DisplayName
      text = ($lines -join ([string][char]10))
      lines = $lines
    }
  }
} catch {
  $payload = @{ ok = $false; error = $_.Exception.Message }
}
$json = $payload | ConvertTo-Json -Depth 6 -Compress
[System.IO.File]::WriteAllText($outPath, $json, (New-Object System.Text.UTF8Encoding($false)))
