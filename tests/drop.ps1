Add-Type -AssemblyName System.Windows.Forms
$form = New-Object System.Windows.Forms.Form
$form.StartPosition='Manual'
$form.Bounds=New-Object System.Drawing.Rectangle(870,10,140,700)
$form.TopMost=$true
$form.ShowInTaskbar=$false
$form.AllowDrop=$true
$form.Text='Drop test'
$form.Add_DragEnter({
  Write-Host "Drag formats:" ($_.Data.GetFormats() -join ',')
  $_.Effect=[Windows.Forms.DragDropEffects]::Copy
})
$form.Add_DragDrop({
  foreach ($file in $_.Data.GetData('FileDrop')) {
    $out = [IO.Path]::Combine($env:TEMP,'attachment-drop.txt')
    [IO.File]::AppendAllText($out,([IO.Path]::GetFileName($file)+':'+[BitConverter]::ToString([IO.File]::ReadAllBytes($file))+[Environment]::NewLine))
  }
})
[Windows.Forms.Application]::Run($form)
