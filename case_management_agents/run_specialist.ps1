# Specialist Agent — Progress a case through all its stages
# Usage: .\run_specialist.ps1 <case_instance_id> <domain>
# Example: .\run_specialist.ps1 cm_abc12345 insurance

param(
    [Parameter(Mandatory=$true)][string]$CaseId,
    [Parameter(Mandatory=$true)][string]$Domain
)
py specialist_agent.py $CaseId $Domain
