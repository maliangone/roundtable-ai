Option Explicit
Dim fso, shell, root, bunPath, appData, userProfile, cmd, rc, errNum, errDesc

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

shell.CurrentDirectory = root
cmd = Chr(34) & bunPath & Chr(34) & " run scripts/create-shortcut.ts"

On Error Resume Next
Err.Clear
rc = shell.Run(cmd, 0, True)
errNum = Err.Number
errDesc = Err.Description
On Error GoTo 0

If errNum <> 0 Then
  MsgBox "Failed to run shortcut script." & vbCrLf & "Bun: " & bunPath & vbCrLf & "Error (" & errNum & "): " & errDesc, 16, "AI Forum"
  WScript.Quit 1
End If

If rc = 0 Then
  MsgBox "Desktop shortcut 'AI Forum' created!", 64, "AI Forum"
Else
  MsgBox "Failed to create desktop shortcut. Exit code: " & rc, 48, "AI Forum"
End If
