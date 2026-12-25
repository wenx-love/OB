# -*- coding: utf-8 -*-
"""生成采集器用的代码模板。

common.py、翻页获取数据.py 的代码在 collector_data/runtime/，是真正的 Python 文件，__名字__ 处在生成时填值。
一键运行.cmd 很短，仍写在这里。
"""
import string

from collector_data.components import RuntimeTemplate

COMMON_T = RuntimeTemplate("common")
COLLECT_T = RuntimeTemplate("collector")

RUN_CMD_T = string.Template(r'''@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PY=$PYTHON"
set "PYARG="
if not exist "%PY%" set "PY=py" & set "PYARG=-3.13"
"%PY%" %PYARG% -c "import iv8, requests" >nul 2>nul
if errorlevel 1 set "PY=python" & set "PYARG="
"%PY%" %PYARG% -c "import iv8, requests" >nul 2>nul
if errorlevel 1 echo 没找到装了 iv8 和 requests 的 64 位 Python 3.13。先执行 pip install iv8==0.1.4 requests，或改本文件第 4 行的解释器路径。& pause & exit /b 1
"%PY%" %PYARG% -X utf8 翻页获取数据.py
echo.
pause
''')

# 打包版没有单独的 Python：让生成器 exe 自己跑项目（--run）。
RUN_CMD_EXE_T = string.Template(r'''@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "APP=$APP"
if not exist "%APP%" echo 找不到生成器程序。挪过位置的话，重新生成项目，或改本文件第 4 行的路径。& pause & exit /b 1
"%APP%" --run "%~dp0.."
echo.
pause
''')
