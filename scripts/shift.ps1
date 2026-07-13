[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateSet('sol', 'terra', 'fable', 'sonnet', 'opus', 'codex')]
    [string]$Agent,

    [Parameter(Position = 1)]
    [ValidateSet('review', 'implement', 'plan', 'handoff', 'debug', 'docs')]
    [string]$Mode,

    [Parameter(Position = 2, ValueFromRemainingArguments = $true)]
    [string[]]$Task
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$RosterPath = Join-Path $Root 'agents\roster.json'
$StatePath = Join-Path $Root 'state\current-task.md'
$HandoffDir = Join-Path $Root 'handoffs'

if (-not (Test-Path -LiteralPath $RosterPath)) {
    throw "Missing roster: $RosterPath"
}

$Roster = Get-Content -Raw -LiteralPath $RosterPath | ConvertFrom-Json
$Role = $Roster.agents.$Agent
if (-not $Role) {
    throw "Unknown agent '$Agent'. Update agents/roster.json if you want to add it."
}

if (-not $Mode) {
    $Mode = $Role.default_mode
}

$TaskText = ($Task -join ' ').Trim()
if (-not $TaskText) {
    $TaskText = Read-Host 'Task or handoff context'
}

$ExistingState = ''
$StateHasContent = $false
if (Test-Path -LiteralPath $StatePath) {
    $ExistingState = (Get-Content -Raw -LiteralPath $StatePath).Trim()
    $MeaningfulStateLines = $ExistingState -split "`r?`n" | Where-Object {
        $Line = $_.Trim()
        $Line -and $Line -notmatch '^#' -and $Line -notmatch '^Use this as the scratchpad'
    }
    $StateHasContent = [bool]$MeaningfulStateLines
}

$Prompt = @"
You are $($Role.display_name) in the Quick Agent Shifting workflow.

Role: $Agent
Mode: $Mode
Tool family: $($Role.tool_family)
Brain power: $($Role.brain_power)
Speed: $($Role.speed)
Mission: $($Role.mission)
Output style: $($Role.output_style)

Before starting:
- Read AGENTS.md and CLAUDE.md.
- Inspect the live repo/files before making claims.
- Keep the work scoped to the task below.
- End with the handoff contract from CLAUDE.md.

Task:
$TaskText
"@

if ($StateHasContent) {
    $Prompt += "`r`n`r`nCurrent task scratchpad:`r`n$ExistingState"
}

New-Item -ItemType Directory -Force -Path $HandoffDir | Out-Null
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$OutFile = Join-Path $HandoffDir "$Stamp-$Agent-$Mode.md"
Set-Content -LiteralPath $OutFile -Value $Prompt -Encoding UTF8

$ClipboardStatus = 'Clipboard not available.'
if (Get-Command Set-Clipboard -ErrorAction SilentlyContinue) {
    Set-Clipboard -Value $Prompt
    $ClipboardStatus = 'Copied to clipboard.'
}

Write-Host $ClipboardStatus
Write-Host "Saved: $OutFile"
Write-Host ''
Write-Output $Prompt