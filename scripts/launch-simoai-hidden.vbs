Option Explicit

Dim shell, files, script, powershell, command, http, attempt, ready
Dim chrome, url
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
script = files.GetParentFolderName(WScript.ScriptFullName) & "\launch-simoai.ps1"
powershell = shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"
command = """" & powershell & """ -NoProfile -ExecutionPolicy Bypass -File """ & script & """ -ShowCompanion"
url = "http://127.0.0.1:3000"

shell.Run command, 0, False
If Not IsSimoAIReady(url) Then
  ready = False
  For attempt = 1 To 180
    WScript.Sleep 500
    If IsSimoAIReady(url) Then
      ready = True
      Exit For
    End If
  Next
  If Not ready Then
    MsgBox "SimoAI could not start on port 3000. The port may be in use by another app.", vbExclamation, "SimoAI"
    WScript.Quit 1
  End If
End If

chrome = shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\Google\Chrome\Application\chrome.exe"
If Not files.FileExists(chrome) Then
  chrome = shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Google\Chrome\Application\chrome.exe"
End If
If Not files.FileExists(chrome) Then
  chrome = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Google\Chrome\Application\chrome.exe"
End If

If files.FileExists(chrome) Then
  shell.Run """" & chrome & """ --new-tab """ & url & """", 1, False
Else
  shell.Run url, 1, False
End If

Function IsSimoAIReady(address)
  On Error Resume Next
  Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
  http.SetTimeouts 500, 500, 1000, 1000
  http.Open "GET", address & "/api/health", False
  http.Send
  IsSimoAIReady = (Err.Number = 0 And http.Status = 200 And InStr(http.ResponseText, """app"":""SimoAI""") > 0)
  Err.Clear
  On Error GoTo 0
End Function
