@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "SCRIPT=%~dp0生成采集器.py"
if not exist "%SCRIPT%" (
  echo 找不到 生成采集器.py
  pause
  exit /b 1
)
where pythonw >nul 2>nul && (start "" pythonw "%SCRIPT%" & exit /b 0)
where pyw >nul 2>nul && (start "" pyw -3 "%SCRIPT%" & exit /b 0)
if exist "%LOCALAPPDATA%\Programs\Python\Python313\pythonw.exe" (start "" "%LOCALAPPDATA%\Programs\Python\Python313\pythonw.exe" "%SCRIPT%" & exit /b 0)
for /d %%D in ("%USERPROFILE%\.conda\envs\*") do if exist "%%D\pythonw.exe" (start "" "%%D\pythonw.exe" "%SCRIPT%" & exit /b 0)
echo 没找到 pythonw（需要 64 位 Windows + Python 3.13 + iv8）。也可以到仓库的 Releases 页面下载 exe 版直接用。
pause
exit /b 1