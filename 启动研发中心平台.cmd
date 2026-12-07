@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\development\start-preview.ps1"
if errorlevel 1 pause
