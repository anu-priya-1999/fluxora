<#
.SYNOPSIS
    Safe, fail-closed teardown script for Fluxora ephemeral AWS staging infrastructure.
    Defaults to a non-destructive preview. Never executes against production.
    WARNING: Must NOT be executed against AWS before all 96 Global Steps are complete.
#>
[CmdletBinding()]
param(
    [switch]$Execute,

    [string]$ConfirmStaging = "",

    [string]$ExpectedAccountId = "",

    [string]$ExpectedRegion = "us-east-1",

    [string]$VarFile = "terraform.tfvars",

    [string]$StagingDir = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($StagingDir)) {
    $scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
    $StagingDir = Join-Path $scriptDir "..\infra\envs\staging"
}

function Fail-Closed {
    param([string]$Message)
    Write-Error "FAIL-CLOSED: $Message"
    exit 1
}

# 1. Resolve and verify staging directory (refuse production paths)
$resolvedStagingDir = (Resolve-Path -Path $StagingDir -ErrorAction SilentlyContinue)
if (-not $resolvedStagingDir) {
    Fail-Closed "Staging Terraform directory not found: $StagingDir"
}

$stagingPath = $resolvedStagingDir.Path
if ($stagingPath -match "(?i)(^|[\\/])(prod|production)([\\/]|$)" -or $stagingPath -notmatch "(?i)[\\/]staging$") {
    Fail-Closed "Refusing to operate outside the staging composition directory ($stagingPath)."
}

# 2. Check environment / workspace guards (fail closed on production)
foreach ($envVar in @("FLUXORA_ENV", "ENVIRONMENT", "NODE_ENV", "TF_WORKSPACE")) {
    $val = [Environment]::GetEnvironmentVariable($envVar)
    if ($val -and $val -match "(?i)^(prod|production)$") {
        Fail-Closed "Refusing teardown: $envVar is set to '$val' (production)."
    }
}

if (-not (Get-Command terraform -ErrorAction SilentlyContinue)) {
    Fail-Closed "terraform CLI is not installed or not on PATH."
}

$workspace = (& terraform "-chdir=$stagingPath" workspace show 2>$null)
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($workspace)) {
    Fail-Closed "Unable to verify Terraform workspace in $stagingPath."
}
$workspace = $workspace.Trim()
if ($workspace -match "(?i)(prod|production)" -or ($workspace -ne "default" -and $workspace -ne "staging")) {
    Fail-Closed "Refusing teardown for non-staging Terraform workspace '$workspace'."
}

# 3. Preview mode (default)
if (-not $Execute) {
    Write-Output "PREVIEW MODE (non-destructive): No AWS resources will be modified or destroyed."
    Write-Output "  Target directory : $stagingPath"
    Write-Output "  Workspace        : $workspace"
    Write-Output "  Expected region  : $ExpectedRegion"
    Write-Output "To execute after Post-Step-96 provisioning, pass:"
    Write-Output "  -Execute -ConfirmStaging 'destroy-fluxora-staging' -ExpectedAccountId '<12-digit-id>' -ExpectedRegion '$ExpectedRegion'"
    Write-Output "  with `$env:FLUXORA_STAGING_TEARDOWN_OPT_IN = 'true'."
    exit 0
}

# 4. Explicit execution opt-in and staging confirmation
if ([Environment]::GetEnvironmentVariable("FLUXORA_STAGING_TEARDOWN_OPT_IN") -ne "true") {
    Fail-Closed "Execution requires FLUXORA_STAGING_TEARDOWN_OPT_IN='true'."
}

if ($ConfirmStaging -cne "destroy-fluxora-staging") {
    Fail-Closed "Execution requires -ConfirmStaging 'destroy-fluxora-staging'."
}

if ($ExpectedAccountId -notmatch "^[0-9]{12}$") {
    Fail-Closed "Execution requires a valid 12-digit -ExpectedAccountId."
}

if ([string]::IsNullOrWhiteSpace($ExpectedRegion)) {
    Fail-Closed "Execution requires -ExpectedRegion."
}

# 5. Verify local/configured state exists before any AWS call or destroy plan
$statePath = Join-Path $stagingPath "terraform.tfstate"
if (-not (Test-Path -Path $statePath)) {
    Fail-Closed "No staging state file found at '$statePath'. Refusing to proceed."
}

$resolvedVarFile = Join-Path $stagingPath $VarFile
if (-not (Test-Path -Path $resolvedVarFile)) {
    Fail-Closed "Staging var file not found: '$resolvedVarFile'."
}

# 6. Verify AWS CLI identity and region match expected staging account (never prints credentials)
if (-not (Get-Command aws -ErrorAction SilentlyContinue)) {
    Fail-Closed "AWS CLI is required to verify target account and region before destruction."
}

$actualAccount = (& aws sts get-caller-identity --query "Account" --output text 2>$null)
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($actualAccount)) {
    Fail-Closed "Failed to verify AWS caller identity."
}
$actualAccount = $actualAccount.Trim()
if ($actualAccount -cne $ExpectedAccountId) {
    Fail-Closed "AWS account mismatch. Expected '$ExpectedAccountId', got '$actualAccount'."
}

$effectiveRegion = [Environment]::GetEnvironmentVariable("AWS_REGION")
if ([string]::IsNullOrWhiteSpace($effectiveRegion)) {
    $effectiveRegion = (& aws configure get region 2>$null)
}
if ([string]::IsNullOrWhiteSpace($effectiveRegion) -or $effectiveRegion.Trim() -cne $ExpectedRegion) {
    Fail-Closed "AWS region mismatch. Expected '$ExpectedRegion', got '$effectiveRegion'."
}

# 7. Show destroy plan before executing destroy
Write-Output "Generating Terraform destroy plan for staging ($stagingPath, workspace=$workspace)..."
& terraform "-chdir=$stagingPath" plan -destroy "-var-file=$resolvedVarFile" -input=false
if ($LASTEXITCODE -ne 0) {
    Fail-Closed "terraform plan -destroy failed."
}

Write-Output "Executing staging teardown..."
& terraform "-chdir=$stagingPath" destroy "-var-file=$resolvedVarFile" -input=false -auto-approve
if ($LASTEXITCODE -ne 0) {
    Fail-Closed "terraform destroy failed."
}

Write-Output "Staging teardown completed cleanly."
