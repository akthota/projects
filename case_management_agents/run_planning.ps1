# Planning Agent — Open a new case from a situation description
# Usage: .\run_planning.ps1 <domain> "<situation>"
# Example: .\run_planning.ps1 insurance "Customer Jane Doe (policy #INS-2024-9982) reporting flood damage at 45 Maple Avenue. Estimated loss $12,500."

param(
    [Parameter(Mandatory=$true)][string]$Domain,
    [Parameter(Mandatory=$true)][string]$Situation
)
py planning_agent.py $Domain $Situation
