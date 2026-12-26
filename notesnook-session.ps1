# Opt-in login only. Never configure this script as the MCP command.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Remember','Resume','Forget')][string]$Mode,
    [Parameter(Mandatory)][ValidatePattern('^[a-z_][a-z0-9_-]*$')][string]$LinuxUser,
    [ValidatePattern('^[a-zA-Z0-9._-]+$')][string]$Distribution = 'AlmaLinux-10'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$purpose = [Text.Encoding]::UTF8.GetBytes('notesnook-live-reader/session/v1')
$prompts = @{
    email = 'Notesnook email (visible, Enter submits)'
    password = 'Notesnook password'
    'choose-email' = 'Type app for TOTP or email to send a code'
    'choose-sms' = 'Type app for TOTP or sms to send a code'
    'code-app' = 'Authenticator app (TOTP) - current 6-digit code'
    'code-email' = 'Email - 6-digit code'
    'code-sms' = 'SMS - 6-digit code'
}

# Read keys directly in Windows Terminal so the PowerShell host's secure-line
# editor cannot swallow an edit. Only the email is ever echoed in clear text.
function Read-NotesnookField([string]$Kind) {
    if ([Console]::IsInputRedirected -or [Console]::IsOutputRedirected) {
        throw 'An interactive console is required.'
    }
    $value = [Security.SecureString]::new()
    $visible = $Kind -eq 'email'
    $code = $Kind.StartsWith('code-')
    [Console]::WriteLine($prompts[$Kind])
    [Console]::Write('> ')
    try {
        while ($true) {
            $key = [Console]::ReadKey($true)
            $ch = $key.KeyChar
            if ($key.Key -eq [ConsoleKey]::Enter) {
                [Console]::WriteLine()
                if (!$value.Length) { throw 'Cancelled.' }
                if ($code -and $value.Length -ne 6) {
                    $value.Clear()
                    [Console]::WriteLine('Enter exactly six digits. Nothing was submitted.')
                    [Console]::Write('> ')
                    continue
                }
                return ,([Text.Encoding]::UTF8.GetBytes([Net.NetworkCredential]::new('', $value).Password))
            }
            if ($key.Key -eq [ConsoleKey]::Escape -or [int]$ch -eq 21) {
                $value.Clear()
                [Console]::Write("`r`nCleared. Enter again.`r`n> ")
                continue
            }
            if ($key.Key -eq [ConsoleKey]::Backspace -or [int]$ch -in 8,127) {
                if ($value.Length) {
                    $value.RemoveAt($value.Length - 1)
                    [Console]::Write("`b `b")
                }
                continue
            }
            if ([char]::IsControl($ch)) { continue }
            if ($code -and $ch -cnotmatch '^[0-9]$') { continue }
            $value.AppendChar($ch)
            if ($visible) { [Console]::Write($ch) } else { [Console]::Write('*') }
        }
    } finally {
        $value.Dispose()
    }
}

$root = "/home/$LinuxUser/notesnook-wsl-live"
$start = [Diagnostics.ProcessStartInfo]::new("$env:SystemRoot\System32\wsl.exe")
$start.UseShellExecute = $false
# Keep the WSL child off the interactive console. Only the Windows prompt
# should own keyboard input and terminal modes while the helper is running.
$start.CreateNoWindow = $true
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.Arguments = "-d $Distribution -u $LinuxUser --cd $root --exec /usr/bin/python3 -IBS $root/wsl.py --windows-session " + $Mode.ToLowerInvariant()
$child = [Diagnostics.Process]::Start($start)
try {
    $child.StandardInput.NewLine = "`n"
    $diagnostic = $child.StandardError.ReadLineAsync()
    while ($true) {
        $pending = $child.StandardOutput.ReadLineAsync()
        do {
            $complete = $pending.Wait(100)
            while ($diagnostic -and $diagnostic.IsCompleted) {
                if ($null -eq $diagnostic.Result) { $diagnostic = $null; break }
                [Console]::Error.WriteLine($diagnostic.Result)
                $diagnostic = $child.StandardError.ReadLineAsync()
            }
        } until ($complete)
        $line = $pending.Result
        if ($null -eq $line) { break }
        if ($line.Length -gt 131072) { throw 'Invalid session response.' }
        $verb, $payload = $line.Split(' ', 2)
        $bytes = $null
        $reply = $null
        try {
            if ($verb -eq 'ask' -and $Mode -eq 'Remember' -and $prompts.ContainsKey($payload)) {
                if ($payload -eq 'email') {
                    [Console]::WriteLine('Backspace deletes one character. Esc or Ctrl+U clears the field. Ctrl+C cancels.')
                }
                $reply = Read-NotesnookField $payload
            } elseif ($verb -in 'seal','open' -and $Mode -ne 'Forget') {
                $bytes = [Convert]::FromBase64String($payload)
                $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
                if ($verb -eq 'seal') {
                    $reply = [Security.Cryptography.ProtectedData]::Protect($bytes,$purpose,$scope)
                } else {
                    $reply = [Security.Cryptography.ProtectedData]::Unprotect($bytes,$purpose,$scope)
                }
            } else { throw 'Unexpected session message.' }
            $child.StandardInput.WriteLine([Convert]::ToBase64String($reply))
            $child.StandardInput.Flush()
        } finally {
            if ($null -ne $bytes) { [Array]::Clear($bytes,0,$bytes.Length) }
            if ($null -ne $reply) { [Array]::Clear($reply,0,$reply.Length) }
            $line = $payload = $pending = $null
        }
    }
    $child.WaitForExit()
    while ($diagnostic -and $null -ne $diagnostic.Result) {
        [Console]::Error.WriteLine($diagnostic.Result)
        $diagnostic = $child.StandardError.ReadLineAsync()
    }
    if ($child.ExitCode -ne 0) { throw 'Session helper stopped.' }
} catch {
    throw 'Notesnook session failed. Check the helper status, Windows user and saved session. No automatic retry.'
} finally {
    $child.StandardInput.Close()
    $child.Dispose()
}
