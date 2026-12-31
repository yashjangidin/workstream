#define MyAppName "Workstream"
#define MyAppPublisher "Workstream"
; build-installer.ps1 gives MyAppVersion and AgentPublishDir
[Setup]
AppId={{5C76E57E-058A-4DCB-ADDB-51B363A4CF7C}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL=https://workstream.pages.dev
AppSupportURL=https://workstream.pages.dev/privacy.html
VersionInfoVersion={#MyAppVersion}
VersionInfoDescription=Workstream time tracker setup
SetupIconFile=..\apps\employee-agent\Assets\workstream.ico
UninstallDisplayIcon={app}\Workstream.exe
UninstallDisplayName=Workstream
DisableProgramGroupPage=yes
DisableDirPage=yes
ArchitecturesAllowed=x64compatible
MinVersion=10.0.17763
CloseApplications=no
DefaultDirName={localappdata}\Programs\Workstream
DefaultGroupName=Workstream
OutputBaseFilename=WorkstreamSetup
Compression=lzma2
SolidCompression=yes
PrivilegesRequired=lowest
[InstallDelete]
; Libraries that the new version no longer uses
Type: files; Name: "{app}\*.dll"
[Files]
Source: "{#AgentPublishDir}\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion
[Icons]
Name: "{autostartup}\Workstream"; Filename: "{app}\Workstream.exe"; Parameters: "--tray"
Name: "{autoprograms}\Workstream"; Filename: "{app}\Workstream.exe"
[Run]
Filename: "{app}\Workstream.exe"; Description: "Launch Workstream"; Flags: nowait postinstall skipifsilent
[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM Workstream.exe"; Flags: runhidden waituntilterminated
Filename: "{app}\Workstream.exe"; Parameters: "--unregister"; Flags: runhidden waituntilterminated skipifdoesntexist
[UninstallDelete]
Type: filesandordirs; Name: "{localappdata}\Workstream"
[Code]
{ The window hides instead of closing, so an update ends the app itself. A running timer goes on after the update. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var Code: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM Workstream.exe', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Sleep(800);
  Result := '';
end;
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
    DelTree(ExpandConstant('{localappdata}\Workstream'), True, True, True);
end;
