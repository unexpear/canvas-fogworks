# Windows release job only. The editor and NSIS installer are checked before the smoke tests.
using namespace System.Security.Cryptography.X509Certificates

$ErrorActionPreference = 'Stop'

function Read-ReleaseCertificate {
    $pin = $env:WINDOWS_CERTIFICATE_SHA256
    if ($pin -notmatch '\A[0-9a-f]{64}\z' -or [string]::IsNullOrWhiteSpace($env:WINDOWS_CERTIFICATE) -or
        [string]::IsNullOrWhiteSpace($env:WINDOWS_CERTIFICATE_PASSWORD)) {
        throw 'Signing requires a base64 PFX, its password and a 64-digit SHA-256 certificate fingerprint.'
    }
    try {
        $pfx = [Convert]::FromBase64String($env:WINDOWS_CERTIFICATE)
        # The key is non-exportable and lives until the loaded certificate is disposed.
        $cert = [X509Certificate2]::new($pfx, $env:WINDOWS_CERTIFICATE_PASSWORD, [X509KeyStorageFlags]::UserKeySet)
    } catch {
        throw 'Unable to open the Windows signing certificate. Check the PFX and password.'
    } finally {
        if ($pfx) { [Array]::Clear($pfx, 0, $pfx.Length) }
        Remove-Item Env:WINDOWS_CERTIFICATE, Env:WINDOWS_CERTIFICATE_PASSWORD
    }
    if (!$cert.HasPrivateKey -or $cert.GetCertHashString('SHA256') -ne $pin) {
        $cert.Dispose()
        throw 'The PFX must include the pinned certificate and its private key.'
    }
    return $cert
}

function Assert-ReleaseSignature([string]$file, [string]$pin) {
    $signature = Get-AuthenticodeSignature -LiteralPath $file
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or
        !$signature.TimeStamperCertificate -or !$signature.SignerCertificate -or
        $signature.SignerCertificate.GetCertHashString('SHA256') -ne $pin) {
        throw "Expected a trusted, timestamped Authenticode signature from the pinned certificate on $file."
    }
}

function New-SignedWindowsBuild {
    if (!$IsWindows) { throw 'Windows signing requires a Windows runner.' }
    $cert = Read-ReleaseCertificate
    $store = [X509Store]::new('My', [StoreLocation]::CurrentUser)
    try {
        $store.Open([OpenFlags]::ReadWrite)
        if ($store.Certificates.Find([X509FindType]::FindByThumbprint, $cert.Thumbprint, $false).Count) {
            throw 'Refusing to replace an existing Windows signing certificate.'
        }
        $store.Add($cert)
        try {
            # Only the public store selector reaches electron-builder and SignTool.
            node scripts/sign-windows.js $cert.Thumbprint
            if ($LASTEXITCODE -ne 0) { throw 'Windows signing or packaging failed.' }
        } finally {
            $store.Remove($cert)
        }
    } finally {
        $store.Dispose()
        $cert.Dispose()
    }
    $version = (Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json).version
    Assert-ReleaseSignature 'release/win-unpacked/Canvas Fogworks.exe' $env:WINDOWS_CERTIFICATE_SHA256
    Assert-ReleaseSignature "release/Canvas Fogworks Setup $version.exe" $env:WINDOWS_CERTIFICATE_SHA256
}

if ($MyInvocation.InvocationName -ne '.') { New-SignedWindowsBuild }
