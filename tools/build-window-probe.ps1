$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$sourcePath = Join-Path $PSScriptRoot "ForegroundWindowProbe.cs"
$outputDirectory = Join-Path $projectRoot "native"
$outputPath = Join-Path $outputDirectory "ForegroundWindowProbe.exe"
$compilerCandidates = @(
    "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)
$compiler = $compilerCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1

if (-not $compiler) {
    throw "Windows C# compiler was not found."
}
if (-not (Test-Path -LiteralPath $sourcePath)) {
    throw "Foreground probe source is missing: $sourcePath"
}

New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
& $compiler /nologo /target:exe /optimize+ "/out:$outputPath" $sourcePath
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $outputPath)) {
    throw "Foreground probe build failed."
}

Write-Host "[built] $outputPath"
