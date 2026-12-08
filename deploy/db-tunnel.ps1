<#
.SYNOPSIS
  Opens a tunnel from this PC to a Turus server's database, for pgAdmin or DBeaver.

.DESCRIPTION
  Finds the server by its Name tag (turus-staging or turus-production), so it keeps
  working when the server's IP changes after a stop and start. It uses Session Manager
  port forwarding: the server needs no open port and no public database.

  Leave this window open while you work, and press Ctrl+C to close the tunnel. Then
  connect with host localhost, port 15432 (or -LocalPort), database sortirapp, user
  report. To make the "report" user, run db-report-user.sh once on the server.

  Needs the AWS CLI and the Session Manager plugin on this PC, and an AWS user that
  may call ec2:DescribeInstances and ssm:StartSession with the document
  AWS-StartPortForwardingSession.

.EXAMPLE
  .\db-tunnel.ps1
  .\db-tunnel.ps1 -Environment production -LocalPort 15433
#>
param(
  [ValidateSet('staging', 'production')]
  [string] $Environment = 'staging',
  [ValidateRange(1024, 65535)]
  [int] $LocalPort = 15432,
  [string] $AwsProfile = '',
  [string] $Region = 'ap-southeast-3'
)

$ErrorActionPreference = 'Stop'

$common = @('--region', $Region)
if ($AwsProfile) { $common += @('--profile', $AwsProfile) }

foreach ($tool in 'aws', 'session-manager-plugin') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    throw "$tool is not installed or not on PATH. See deploy/README.md, 'Querying the database'."
  }
}

$name = "turus-$Environment"
$found = aws ec2 describe-instances @common `
  --filters "Name=tag:Name,Values=$name" 'Name=instance-state-name,Values=pending,running,stopping,stopped' `
  --query 'Reservations[].Instances[].[InstanceId,State.Name]' --output text
if ($LASTEXITCODE -ne 0) { throw "Could not list EC2 instances (see the error above)." }

$rows = @($found -split "`r?`n" | Where-Object { $_.Trim() })
if ($rows.Count -eq 0) { throw "No instance with Name tag '$name' in $Region." }
if ($rows.Count -gt 1) { throw "More than one instance is tagged '$name': $($rows -join '; ')." }

$id, $state = $rows[0] -split '\s+'
if ($state -ne 'running') { throw "$name ($id) is $state. Start it first." }

Write-Host "Tunnel: localhost:$LocalPort -> $name ($id) database. Ctrl+C to close."
aws ssm start-session @common --target $id `
  --document-name AWS-StartPortForwardingSession `
  --parameters "portNumber=5432,localPortNumber=$LocalPort"
