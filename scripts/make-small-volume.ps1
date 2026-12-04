# Builds a 64 MB NTFS volume on a VHD (needs an elevated session, as on a GitHub windows-latest runner) and prints its path.
# A server-image stand-in for "the disk the browser profile lives on is nearly full". Not a laptop: no AV, no OEM drivers.
$vhd = Join-Path $env:RUNNER_TEMP 'forge-small.vhd'
$script = @"
create vdisk file="$vhd" maximum=64 type=fixed
select vdisk file="$vhd"
attach vdisk
create partition primary
format fs=ntfs quick label=FORGESMALL
assign letter=X
"@
$tmp = Join-Path $env:RUNNER_TEMP 'dp.txt'
Set-Content -Path $tmp -Value $script -Encoding ASCII
diskpart /s $tmp
if (-not (Test-Path 'X:\')) { throw 'the small volume did not mount' }
Get-Volume -DriveLetter X | Format-List DriveLetter, FileSystem, Size, SizeRemaining
