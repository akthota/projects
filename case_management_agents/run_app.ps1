# Case Management Agents — Gradio Web Interface
# Usage: .\run_app.ps1

$cmd = if (Get-Command python -ErrorAction SilentlyContinue) { "python" } else { "py" }
Write-Host "Using: $cmd"
Write-Host "Starting Case Management Agents UI at http://localhost:7860"
Write-Host "Press Ctrl+C to stop."
& $cmd app.py
