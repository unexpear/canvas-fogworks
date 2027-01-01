# No network, system trust changes or certificate store writes.
using namespace System.Security.Cryptography
using namespace System.Security.Cryptography.X509Certificates
. "$PSScriptRoot/sign-windows.ps1"

function Assert-Rejected([scriptblock]$action, [string]$message) {
    try { & $action }
    catch {
        if ($_.Exception.Message -notmatch $message) { throw }
        return
    }
    throw "Expected rejection matching $message"
}

$env:WINDOWS_CERTIFICATE_SHA256 = 'bad pin'
Assert-Rejected { Read-ReleaseCertificate } 'Signing requires'
$rsa = [RSA]::Create(2048)
$request = [CertificateRequest]::new('CN=Temporary signing test', $rsa, [HashAlgorithmName]::SHA256, [RSASignaturePadding]::Pkcs1)
$now = [DateTimeOffset]::UtcNow
$sample = $request.CreateSelfSigned($now.AddMinutes(-5), $now.AddMinutes(5))
try {
    $pin = $sample.GetCertHashString('SHA256').ToLowerInvariant()
    $password = [Guid]::NewGuid().ToString()
    $pfx = [Convert]::ToBase64String($sample.Export([X509ContentType]::Pfx, $password))
    $env:WINDOWS_CERTIFICATE_SHA256 = $pin
    $env:WINDOWS_CERTIFICATE = $pfx
    $env:WINDOWS_CERTIFICATE_PASSWORD = ''
    Assert-Rejected { Read-ReleaseCertificate } 'Signing requires'
    $env:WINDOWS_CERTIFICATE_PASSWORD = 'incorrect'
    Assert-Rejected { Read-ReleaseCertificate } 'Unable to open'
    $env:WINDOWS_CERTIFICATE_SHA256 = '0' * 64
    $env:WINDOWS_CERTIFICATE = $pfx
    $env:WINDOWS_CERTIFICATE_PASSWORD = $password
    Assert-Rejected { Read-ReleaseCertificate } 'pinned certificate'
    $env:WINDOWS_CERTIFICATE_SHA256 = $pin
    $env:WINDOWS_CERTIFICATE = $pfx
    $env:WINDOWS_CERTIFICATE_PASSWORD = $password
    $loaded = Read-ReleaseCertificate
    $loaded.Dispose()
    if ($env:WINDOWS_CERTIFICATE -or $env:WINDOWS_CERTIFICATE_PASSWORD) { throw 'Leaked credentials.' }

    # Model the result Windows returns for each PE. Real signatures are checked on a configured tag.
    $result = @{ Status = 'Valid'; SignatureType = 'Authenticode'; TimeStamperCertificate = $sample; SignerCertificate = $sample }
    function Get-AuthenticodeSignature([string]$LiteralPath) { return $result }
    Assert-ReleaseSignature 'test.exe' $pin
    Assert-Rejected { Assert-ReleaseSignature 'test.exe' ('1' * 64) } 'pinned'
    foreach ($field in $result.Keys.Clone()) {
        $copy = $result[$field]
        $result[$field] = $null
        Assert-Rejected { Assert-ReleaseSignature 'test.exe' $pin } 'pinned'
        $result[$field] = $copy
    }
} finally {
    $sample.Dispose()
    $rsa.Dispose()
}
Write-Host 'All signing checks passed.'
