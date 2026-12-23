import os,plistlib,subprocess,time,json,tempfile
from pathlib import Path
from finder_transfer import wait_for_files
from profile_setup import install, client_name

client = client_name()
bundle = Path(client + ".app") / "Contents"
info = plistlib.loads((bundle / "Info.plist").read_bytes())
exe = bundle / "MacOS" / info["CFBundleExecutable"]
ini = (bundle / "Resources/application.ini").read_text().splitlines()
version = os.environ.get("EXPECTED_VERSION", "153.9.0")
assert "Name=" + client in ini and "Version=" + version in ini
print("Testing", exe, info["CFBundleIdentifier"], version)

p = Path(tempfile.mkdtemp()).resolve()
stock = os.getenv("STOCK") == "1"
install(p, stock=stock)
with (p/'user.js').open('a') as prefs:
 prefs.write('\nuser_pref("gfx.webrender.software", true);\n')
 prefs.write('user_pref("layers.acceleration.disabled", true);\n')
 prefs.write('user_pref("mail.spotlight.firstRunDone", true);\n')
 # Keep the disposable test profile independent of the macOS Contacts database.
 prefs.write('user_pref("ldap_2.servers.osx.dirType", -1);\n')
 prefs.write('user_pref("extensions.logging.enabled", true);\n')
def mac(*args):
 return subprocess.check_output(['./mac',*map(str,args)],text=True).strip()
folder=p/'DropTest'
folder.mkdir()
finder=subprocess.run(['osascript','-e','tell application "Finder"','-e','open (POSIX file "'+str(folder)+'" as alias)','-e','set bounds of front window to {490, 70, 1010, 670}','-e','get bounds of front window','-e','end tell'],capture_output=True,text=True,timeout=25)
print('Finder',finder.returncode,finder.stdout,finder.stderr)
finder.check_returncode()
def finder_target(target, *, activate):
 # Finder can finish navigation after the AppleScript command returns. Check the
 # target and restore the exposed part of its window before sending any input.
 script = ['set dest to POSIX file "'+str(target)+'" as alias', 'tell application "Finder"']
 if activate:
  script.append('activate')
 script += ['set win to front Finder window', 'set target of win to dest',
            'set bounds of win to {490, 70, 1010, 670}',
            'repeat 40 times', 'delay 0.1',
            'if (target of win as alias) is dest then return POSIX path of dest',
            'end repeat', 'error "Finder failed to open the requested folder"', 'end tell']
 ready = subprocess.check_output(['osascript',*[arg for line in script for arg in ('-e',line)]],
                                 text=True, timeout=10)
 assert Path(ready.strip()).samefile(target)
 time.sleep(.85)

def finder_keys(op, target):
 finder_target(target, activate=True)
 mac('finder-'+op)
 if op=='copy' and not mac('read'):
  time.sleep(.5)
  mac('finder-copy')
 time.sleep(.2)
 mac('return-to-mail')
 time.sleep(.3)
event=p/'events.txt'
mail=[('first file.txt',b'abc'),('two.bin',bytes([0,255,1]))]
pc=[('local file.txt',b'abc'),('other.bin',bytes([0,255,1]))]
for n in (1,2):
 src=p/('Source'+str(n))
 src.mkdir()
 for name,val in pc[:n]:(src/name).write_bytes(val)
import base64
checks={}
seen=0
op=None
with open(p/'log','w') as log:
 proc=subprocess.Popen([str(exe),'-offline','-no-remote','-profile',str(p)],stdout=log,stderr=log,env={**os.environ,'MOZ_WEBRENDER_SOFTWARE':'1'})
 os.environ["MAIL_PID"] = str(proc.pid)
 try:
  for i in range(6200):
   time.sleep(.05)
   if proc.poll() is not None:break
   if i in (65,130,220,340) and not event.exists():
    print(mac('decline'))
   if i in (160,500) and not event.exists():
    print('Waiting for offline profile',mac('info'))
    if (p/'extensions.json').exists():
     for addon in json.loads((p/'extensions.json').read_text())['addons']:
      if addon['id'] in ('helper@local.invalid','attachment-tools@apuleius27.github.io'):
       print('Test add-on',addon['id'],addon.get('active'),addon.get('appDisabled'))
   if not event.exists():continue
   lines=event.read_text().splitlines()
   if seen>=len(lines):continue
   action=lines[seen];seen+=1
   print('TEST',action)
   op,*args=action.split()
   if op=='error':
    print('Pasteboard file URLs',mac('urls'))
    if (p/'copy-key.txt').exists():print('Last copy key',(p/'copy-key.txt').read_text())
    break
   if op=='done':break
   if op in ('seedClipboard','replaceClipboard'):
    if op=='seedClipboard':
     old=p/'previous.txt'
     old.write_text('unrelated file')
     mac('seed',old)
    else:
     mac('replace')
    (p/'clipboard-ready').touch()
    continue
   if op.startswith('pickFiles'):
    # Keep the helper's selection and rule out a paste from the previous test.
    mac('clear')
    print(mac('c'))
    continue
   if op in ('rightclick','slowKey','slowPaste'):
    if op=='slowPaste':
     assert not mac('urls'), 'Stale pasteboard items'
    if op=='slowKey':
     # The helper already selected and focused the first attachment.
     print(mac('c'))
    else:
     print(mac('v' if op=='slowPaste' else 'rightclick',*args))
    continue
   if op=='timing':
    if args[0].endswith('Cancel'):
     checks[args[0]]=mac('read-text')=='newer text'
    else:
     checks[args[0]]=mac('read')=='first file.txt YWJj'
    continue
   if op=='result':
    _,kind,data=action.split(' ',2)
    expected=pc if kind.startswith(('pc','Compose')) else mail
    checks[kind]=sorted(json.loads(data))==sorted([name,*val] for name,val in expected[:int(kind[-1])])
    continue
   count=int(op[-1])
   if op.startswith('copy'):
    # The helper focuses the attachment list. A second click can change
    # selection if the window is still resizing after a compose window closes.
    mac('clear')
    print(mac('c'))
    for _ in range(16):
     time.sleep(.1)
     data=mac('read').splitlines()
     if data:break
    print('Pasteboard',data)
    if not data and (p/'copy-key.txt').exists():print('Last copy key',(p/'copy-key.txt').read_text())
    checks[op]=data==[name+' '+base64.b64encode(val).decode() for name,val in mail[:count]]
   if op.startswith(('finder','drag')):
    # Isolate each transfer so a late write cannot satisfy the next check.
    target=p/op
    target.mkdir()
    if op.startswith('finder'):
     finder_keys('paste',target)
    else:
     finder_target(target, activate=False)
     print(mac('drag',*args,935,420))
    checks[op]=wait_for_files(target,dict(mail[:count]))
    if op.startswith('drag'):
     print('After drop:',mac('info'))
     mac('focus-mail')
    (p/(op+'-checked')).touch()
    continue
   if op.startswith('pc'):
    src=p/('Source'+str(count))
    mac('clear')
    finder_keys('copy',src)
    data=mac('read').splitlines()
    print('Finder selection on pasteboard',data,mac('urls'))
    assert sorted(data)==sorted(name+' '+base64.b64encode(val).decode() for name,val in pc[:count])
   if op.startswith(('pc','email')):print(mac('v',*args))
 finally:
  proc.terminate()
print('RESULT',checks)
print((p/'log').read_text(errors='replace')[-4000:])
assert op=='done' and len(checks)==27 and all(checks.values())
