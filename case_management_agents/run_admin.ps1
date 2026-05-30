# Planning Admin Agent — Deploy a case type definition
# Usage: .\run_admin.ps1 <domain> "<instruction>"
# Example: .\run_admin.ps1 insurance "Create an insurance claim case with Intake, Investigation, Decision, and Payout stages"

param(
    [Parameter(Mandatory=$true)][string]$Domain,
    [Parameter(Mandatory=$true)][string]$Instruction
)
py planning_admin_agent.py $Domain $Instruction
