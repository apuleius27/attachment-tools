import os,subprocess,time,json,ctypes as c,tempfile
from pathlib import Path
assert os.name=='nt'
user=c.windll.user32
user.SetProcessDPIAware()
print('Desktop',user.GetSystemMetrics(0),user.GetSystemMetrics(1))
from profile_setup import install, client_name

client = client_name()
ini = Path("core/application.ini").read_text().splitlines()
version = os.environ.get("EXPECTED_VERSION", "153.9.0")
assert "Name=" + client in ini and "Version=" + version in ini
exe = Path("core") / (client.lower() + ".exe")
print("Testing", exe, version)

p = Path(tempfile.mkdtemp()).resolve()
stock = os.getenv("STOCK") == "1"
install(p, stock=stock)
def ps(code):
 return subprocess.check_output(['powershell','-NoProfile','-STA','-Command','Add-Type -AssemblyName System.Windows.Forms;'+code],text=True).strip()
def ctrl(letter):
 for k,up in [(17,0),(ord(letter),0),(ord(letter),2),(17,2)]:
  user.keybd_event(k,0,up,0)
  time.sleep(.04)
def focused():
 title=c.create_unicode_buffer(200)
 user.GetWindowTextW(user.GetForegroundWindow(),title,200)
 return title.value
event=p/'events.txt'
drop=Path(os.environ['TEMP'])/'attachment-drop.txt'
out=None
log=(p/'log').open('w')
proc=subprocess.Popen([str(exe),'-offline','-no-remote','-profile',str(p)],stdout=log,stderr=log)
checks={}
seen=0
op=None
for i in range(4800):
 if proc.poll() is not None:break
 time.sleep(.05)
 if focused()=='Attachment Tools':
  print('ALERT',ps("""Add-Type -AssemblyName UIAutomationClient; $window=[Windows.Automation.AutomationElement]::FocusedElement; if ($window){$w=[Windows.Automation.TreeWalker]::ControlViewWalker; while ($window -and $window.Current.Name -ne 'Attachment Tools'){$window=$w.GetParent($window)};if ($window){$window.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) | ForEach-Object {$_.Current.Name} | Select-Object -First 10}}"""))
  if focused()=='Attachment Tools':
   user.keybd_event(13,0,0,0);user.keybd_event(13,0,2,0)
 if not event.exists():continue
 lines=event.read_text(encoding='utf8').splitlines()
 if seen>=len(lines):continue
 action=lines[seen];seen+=1
 op,*args=action.split()
 print('TEST',action,focused())
 if op in ['done','error']:break
 if op in ('seedClipboard','replaceClipboard'):
  if op=='seedClipboard':
   old=p/'previous.txt'
   old.write_text('unrelated file')
   ps("$list=New-Object System.Collections.Specialized.StringCollection;[void]$list.Add('"+str(old)+"');[Windows.Forms.Clipboard]::SetFileDropList($list)")
  else:
   ps("[Windows.Forms.Clipboard]::SetText('newer text')")
  (p/'clipboard-ready').touch()
  continue
 if op.startswith('pickFiles'):
  # Do not click again here. That would deselect the second attachment.
  assert user.OpenClipboard(None)
  try:
   assert user.EmptyClipboard()
  finally:
   user.CloseClipboard()
  ctrl('C')
  continue
 if op in ('rightclick','slowKey'):
  user.SetCursorPos(*map(int,args))
  time.sleep(.1)
  down,up=(8,16) if op=='rightclick' else (2,4)
  user.mouse_event(down,0,0,0,0)
  user.mouse_event(up,0,0,0,0)
  if op=='slowKey':
   time.sleep(.15)
   ctrl('C')
  continue
 if op=='slowPaste':
  assert not user.IsClipboardFormatAvailable(15), 'Stale CF_HDROP'
  ctrl('V')
  continue
 if op=='timing':
  if args[0].endswith('Cancel'):
   checks[args[0]]=ps('[Windows.Forms.Clipboard]::GetText()')=='newer text'
  else:
   checks[args[0]]=ps('[IO.Path]::GetFileName([Windows.Forms.Clipboard]::GetFileDropList()[0])')=='first file.txt'
  continue
 if op=='result':
  _,kind,data=action.split(' ',2)
  expected=[['first file.txt',97,98,99],['two.bin',0,255,1]] if kind.startswith(('email','Inbox','Sent')) else [['local file.txt',97,98,99],['other.bin',0,255,1]]
  checks[kind]=json.loads(data)==expected[:int(kind[-1])]
  continue
 count=int(op[-1])
 if op.startswith('copy'):
  ps('[Windows.Forms.Clipboard]::Clear()')
  ctrl('C')
  time.sleep(.4)
  data=ps("""foreach ($f in [Windows.Forms.Clipboard]::GetFileDropList()) { [IO.Path]::GetFileName($f)+':'+[BitConverter]::ToString([IO.File]::ReadAllBytes($f)) }""")
  print('Windows FileDrop',data)
  checks[op]=data.splitlines()==['first file.txt:61-62-63','two.bin:00-FF-01'][:count]
 if op.startswith('pc'):
  paths=[]
  for name,data in [('local file.txt',b'abc'),('other.bin',bytes([0,255,1]))][:count]:
   f=p/name;f.write_bytes(data);paths.append(str(f))
  ps("$list=New-Object System.Collections.Specialized.StringCollection;"+''.join("[void]$list.Add('"+f+"');" for f in paths)+"[Windows.Forms.Clipboard]::SetFileDropList($list)")
 if op.startswith(('pc','email')):
  print('Paste focus',focused())
  ctrl('V')
 if op.startswith('drag'):
  if out is None:
   out=subprocess.Popen(['powershell','-NoProfile','-STA','-File','tests/drop.ps1'])
   time.sleep(.8)
  x,y=map(int,args)
  user.SetCursorPos(x,y);time.sleep(.15)
  user.mouse_event(2,0,0,0,0);time.sleep(.4)
  for n in range(1,26):
   user.SetCursorPos(x+(935-x)*n//25,y+(360-y)*n//25);time.sleep(.035)
  time.sleep(.25);user.mouse_event(4,0,0,0,0);time.sleep(.35)
  data=drop.read_text() if drop.exists() else ''
  print('Windows drop',data)
  checks[op]=data.splitlines()==['first file.txt:61-62-63','two.bin:00-FF-01'][:count]
  if drop.exists():drop.unlink()
print('RESULT',checks,'window',focused())
proc.terminate();log.close()
if out:out.terminate()
print((p/'log').read_text(errors='replace')[-1600:])
assert op=='done' and len(checks)==(8 if stock else 25) and (stock or all(checks.values()))
