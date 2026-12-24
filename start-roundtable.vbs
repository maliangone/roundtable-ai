Option Explicit
Dim fso, shell, root, bunPath, appData, userProfile, port, url, cmd, rc
Dim errNum, errDesc, logPath, ts, logText, shellApp, opened

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(WScript.ScriptFullName)

appData = shell.ExpandEnvironmentStrings("%APPDATA%")
userProfile = shell.ExpandEnvironmentStrings("%USERPROFILE%")
bunPath = appData & "\npm\node_modules\bun\bin\bun.exe"
If Not fso.FileExists(bunPath) Then
  bunPath = userProfile & "\.bun\bin\bun.exe"
End If
If Not fso.FileExists(bunPath) Then
  bunPath = "bun"
End If

port = shell.ExpandEnvironmentStrings("%PORT%")
If port = "" Or port = "%PORT%" Then
  port = "3847"
End If
url = "http://127.0.0.1:" & port

shell.CurrentDirectory = root
cmd = Chr(34) & bunPath & Chr(34) & " run scripts/launch.ts --no-open"

On Error Resume Next
Err.Clear
rc = shell.Run(cmd, 0, True)
errNum = Err.Number
errDesc = Err.Description
On Error GoTo 0

If errNum <> 0 Then
  MsgBox "Failed to launch AI Forum." & vbCrLf & "Bun: " & bunPath & vbCrLf & "Error (" & errNum & "): " & errDesc, 16, "AI Forum"
  WScript.Quit 1
End If

If rc <> 0 Then
  logPath = root & "\data\launch.log"
  logText = ""
  If fso.FileExists(logPath) Then
    On Error Resume Next
    Set ts = fso.OpenTextFile(logPath, 1, False)
    If Err.Number = 0 Then
      If Not ts.AtEndOfStream Then
        logText = ts.ReadAll
      End If
      ts.Close
    End If
    On Error GoTo 0
  End If
  If Len(logText) > 800 Then
    logText = "..." & Right(logText, 800)
  End If
  If logText <> "" Then
    MsgBox "AI Forum failed to start (exit code " & rc & ")." & vbCrLf & vbCrLf & logText & vbCrLf & vbCrLf & "Log: " & logPath, 16, "AI Forum"
  Else
    MsgBox "AI Forum failed to start (exit code " & rc & ")." & vbCrLf & "Check logs in: " & root & "\data", 16, "AI Forum"
  End If
  WScript.Quit rc
End If

opened = False
On Error Resume Next
Err.Clear
shell.Run url, 1, False
If Err.Number = 0 Then
  opened = True
Else
  Err.Clear
  Set shellApp = CreateObject("Shell.Application")
  shellApp.ShellExecute url, "", "", "open", 1
  If Err.Number = 0 Then
    opened = True
  End If
End If
On Error GoTo 0

If Not opened Then
  MsgBox "AI Forum is running, but the browser could not be opened automatically." & vbCrLf & "Please open: " & url, 48, "AI Forum"
End If
