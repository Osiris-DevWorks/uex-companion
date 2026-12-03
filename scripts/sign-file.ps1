# Signs one file with Azure Artifact Signing (Smart Citizen's sign_file.ps1). electron-builder calls it through
# scripts/sign.js for every .exe it builds (the app, elevate.exe, the uninstaller, the installer and the portable
# exe), only in a release build where azure/login has already signed in.
#
# Reads the same repository variables as release.yml, passed in as environment variables:
# AZURE_SIGNING_ENDPOINT, AZURE_SIGNING_ACCOUNT, AZURE_SIGNING_PROFILE.
#
# The file is copied into an empty folder as an .exe, signed there by folder and filter, and copied back,
# because the signing module signs folders and some files handed over are temporary names.
param([Parameter(Mandatory = $true)][string]$File)

$ErrorActionPreference = "Stop"

if (-not (Get-Module -ListAvailable -Name ArtifactSigning)) {
    Install-Module -Name ArtifactSigning -Scope CurrentUser -Force -AllowClobber
}

$work = Join-Path ([System.IO.Path]::GetTempPath()) ("uexc-sign-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $work | Out-Null
try {
    $copy = Join-Path $work "file.exe"
    Copy-Item -LiteralPath $File -Destination $copy
    $params = @{
        Endpoint               = $env:AZURE_SIGNING_ENDPOINT
        CodeSigningAccountName = $env:AZURE_SIGNING_ACCOUNT
        CertificateProfileName = $env:AZURE_SIGNING_PROFILE
        FilesFolder            = $work
        FilesFolderFilter      = "exe"
        FileDigest             = "SHA256"
        TimestampRfc3161       = "http://timestamp.acs.microsoft.com"
        TimestampDigest        = "SHA256"
    }
    Invoke-ArtifactSigning @params
    Copy-Item -LiteralPath $copy -Destination $File -Force
}
finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
