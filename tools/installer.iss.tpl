#define MyAppName "谱刻 PICKSCORE"
#define MyAppVersion "{{VERSION}}"
#define MyAppPublisher "PICKSCORE"
#define MyAppExeName "启动谱刻.bat"

[Setup]
AppId={{8F3A2F4E-7C6B-4D31-9A6E-2B5C1D9E7A46}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={code:GetDefaultDir}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=D:\拾谱\dist
OutputBaseFilename={{OUTBASE}}
SetupIconFile=D:\拾谱\dist\_build\谱刻PICKSCORE\谱刻.ico
UninstallDisplayIcon={app}\谱刻.ico
Compression=none
SolidCompression=no
WizardStyle=modern
MinVersion=10.0
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
ShowLanguageDialog=no
VersionInfoVersion={{VERSION}}.0
VersionInfoDescription=谱刻 PICKSCORE v{{VERSION}} 安装程序
VersionInfoProductName=谱刻 PICKSCORE
VersionInfoProductVersion={{VERSION}}.0

[Languages]
Name: "chinese"; MessagesFile: "D:\拾谱\dist\_tools\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加任务："; Flags: checkedonce

[Files]
Source: "D:\拾谱\dist\_build\PICKSCORE.7z"; DestDir: "{tmp}"; DestName: "PICKSCORE.7z"; Flags: deleteafterinstall
Source: "D:\拾谱\dist\_tools\7Zip\7z.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "D:\拾谱\dist\_tools\7Zip\7zG.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "D:\拾谱\dist\_tools\7Zip\7z.dll"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "D:\拾谱\dist\_build\谱刻PICKSCORE\谱刻.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\谱刻.ico"; Comment: "把声音变成谱子"
Name: "{group}\使用说明"; Filename: "{app}\使用说明.txt"
Name: "{group}\卸载 {#MyAppName}"; Filename: "{uninstallexe}"; IconFilename: "{app}\谱刻.ico"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\谱刻.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Description: "立即启动 {#MyAppName}"; Flags: nowait postinstall skipifsilent shellexec

; v0.67.1：运行环境由 7z 在安装后解压，Inno 不记录这些文件，必须显式清理，否则卸载后残留约 1.3 GB。
; 只删谱刻自己释放的文件/目录，不递归删除用户自选的已有目录里的其他内容。
[UninstallDelete]
Type: filesandordirs; Name: "{app}\python"
Type: filesandordirs; Name: "{app}\web"
Type: filesandordirs; Name: "{app}\server"
Type: files; Name: "{app}\启动谱刻.bat"
Type: files; Name: "{app}\创建桌面快捷方式.bat"
Type: files; Name: "{app}\使用说明.txt"
Type: files; Name: "{app}\谱刻.ico"
Type: dirifempty; Name: "{app}"

[Code]
function GetDefaultDir(Param: String): String;
begin
  if DirExists('D:\') then
    Result := 'D:\谱刻PICKSCORE'
  else
    Result := ExpandConstant('{localappdata}\Programs\PICKSCORE');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  FreeApp, TotalApp, FreeTmp, TotalTmp: Int64;
  NeedApp, NeedTmp: Int64;
begin
  Result := '';
  NeedApp := Int64({{NEED_APP_MB}}) * 1024 * 1024;
  NeedTmp := Int64({{NEED_TMP_MB}}) * 1024 * 1024;
  if not GetSpaceOnDisk64(ExtractFileDrive(WizardForm.DirEdit.Text), FreeApp, TotalApp) then
  begin
    Result := '无法读取安装目录所在磁盘的可用空间，请检查安装路径。';
    exit;
  end;
  if FreeApp < NeedApp then
  begin
    Result := '安装目录所在磁盘可用空间不足：至少需要 {{NEED_APP_MB}} MB，当前可用 ' +
              IntToStr(FreeApp div 1048576) + ' MB。' + #13#10 +
              '请更换安装位置或清理磁盘后重试。';
    exit;
  end;
  if not GetSpaceOnDisk64(ExtractFileDrive(ExpandConstant('{tmp}')), FreeTmp, TotalTmp) then
  begin
    Result := '无法读取系统临时目录所在磁盘的可用空间。';
    exit;
  end;
  if FreeTmp < NeedTmp then
  begin
    Result := '系统盘临时目录空间不足：至少需要 {{NEED_TMP_MB}} MB，当前可用 ' +
              IntToStr(FreeTmp div 1048576) + ' MB。' + #13#10 +
              '请清理系统盘后重试。';
    exit;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
  Params, Exe, AppDir: String;
  ShowFlag: Integer;
begin
  if CurStep = ssPostInstall then
  begin
    AppDir := ExpandConstant('{app}');
    WizardForm.StatusLabel.Caption := '正在解压谱刻运行环境（约 {{EXTRACT_GB}} GB），请稍候……';
    Params := 'x -y -o"' + AppDir + '" "' + ExpandConstant('{tmp}\PICKSCORE.7z') + '"';
    if WizardSilent then
    begin
      Exe := ExpandConstant('{tmp}\7z.exe');
      ShowFlag := SW_HIDE;
    end
    else
    begin
      Exe := ExpandConstant('{tmp}\7zG.exe');
      ShowFlag := SW_SHOWNORMAL;
    end;
    if (not Exec(Exe, Params, '', ShowFlag, ewWaitUntilTerminated, ResultCode)) or (ResultCode <> 0) then
    begin
      if ResultCode = 255 then
        MsgBox('已取消解压，安装未完成。', mbInformation, MB_OK)
      else
        MsgBox('谱刻运行环境解压失败（错误码 ' + IntToStr(ResultCode) + '）。' + #13#10 +
               '请确认目标磁盘至少剩余 {{NEED_APP_MB}} MB 空间后重新安装。', mbError, MB_OK);
      RaiseException('7z extract failed');
    end;
    if (not FileExists(AppDir + '\python\python.exe')) or (not FileExists(AppDir + '\server\main.py')) then
    begin
      MsgBox('解压完成但缺少关键文件，请重新安装。', mbError, MB_OK);
      RaiseException('missing extracted files');
    end;
  end;
end;