# Build and test Attachment Tools 1.0.1

## Build the XPI

Run these commands from the repository root with Python 3. The build uses only the Python standard library.

```sh
python3 build.py
sha256sum -c SHA256SUMS
```

On macOS, use `shasum -a 256 -c SHA256SUMS` to verify the checksum. On Windows, run `py -3 build.py` and compare the printed checksum with [SHA256SUMS](../SHA256SUMS).

The build reads the version from the [manifest](../src/manifest.json) and creates `attachment-tools-1.0.1.xpi`. The archive contains the five files in [src](../src) with fixed timestamps. The JavaScript is included as written, with no compilation or minification.

## How the add-on works

- The [background script](../src/background.js) uses the standard `menus` permission to add **Copy files** to the attachment menu and **Paste attachment** to the compose body menu.
- The [Experiment API](../src/schema.json) starts the event listeners and exposes copy and paste commands. The [implementation](../src/api.js) handles shortcuts in the attachment list and file paste in the email body. It leaves ordinary text paste to the mail client.
- Both copy commands replace the clipboard contents immediately. On Linux, a unique marker distinguishes a new copy from a delayed Wayland notification about the add-on’s own clipboard write. During a download, the add-on checks whether the clipboard has changed and remembers an early paste only for the editor that received it. A newer copy cancels the pending transfer. A folder cannot queue a paste, so wait for confirmation before pasting there.
- Copying multiple files requires a file list that the desktop can read. The add-on uses GTK clipboard formats on Linux, `CF_HDROP` on Windows and `NSPasteboard` on macOS. The Windows and macOS code calls system libraries through `ctypes`. The XPI contains no native binaries.
- On Linux and Windows, the add-on prepares temporary files for dragging received attachments into folders. On macOS, both clients handle the drop into Finder.
- Each copy or drag gets its own files. If another app edits an earlier copy, copying the same attachment again still returns the original email contents.

## Automated checks

Betterbird is the primary test client. We run the same checks in Thunderbird for compatibility. Each client runs in a separate job.

Run `node tests/shortcuts.cjs` with Node.js to check shortcuts, menus, permissions, clipboard parsing and selection changes.

The desktop tests use synthetic messages and fresh offline profiles. They compare filenames and contents for a single file and for two files selected together. A separate [test helper](../tests/profile_setup.py) creates emails and reads attachments. It is excluded from the XPI. The tests send no email.

In each client, we copy one attachment and then two from the Inbox, Sent and a compose window. We paste into a separate email with the keyboard and the **Paste attachment** menu item. We also edit the temporary copy of an Inbox attachment, keeping its length unchanged. We copy the same attachment again with **Copy files** and check that the new email receives the original bytes.

The timing tests put an unrelated file on the system clipboard, pause the test message's attachment download and paste before it finishes. They verify the previous file is unavailable, the selected attachment arrives once, and a newer clipboard entry cancels both the copy and the waiting paste. They repeat these checks with the keyboard and the context menu.

| System | Checks per client | Desktop checks |
| --- | :---: | --- |
| Linux (X11) | 30 | Inbox, Sent and compose windows, keyboard and menu paste, GTK file drops, text paste and cleanup |
| Windows Server 2022 | 25 | Windows clipboard file lists and a Windows Forms drop target |
| macOS (Intel and Apple silicon) | 27 per architecture | Command shortcuts, copy and paste with Finder, and drag and drop into Finder |

### Windows 11 File Explorer

The automated Windows tests use a Windows Forms drop target. To check File Explorer separately, use a PDF, a ZIP file and both files together. Test **Copy files**, keyboard copy, dragging into Explorer, and copying from Explorer back into an email.

#### Switching to File Explorer during a download

1. Copy an unrelated file. Then select a large email attachment, press **Ctrl+C** and switch to File Explorer while the attachment downloads.
2. Press **Ctrl+V** in an empty folder before the download finishes. The folder should stay empty.
3. Keep File Explorer in front. After the download finishes, press **Ctrl+V** again. Verify the attachment name and contents.
4. Repeat with the **Copy files** context menu. For each method, also copy a different file during the download. Only the newer file should paste.

### Linux

Install Xvfb, xauth, xclip, xdotool and the Python GTK 3 bindings. Pass the paths to one or both mail clients. The script starts its own X display.

```sh
python3 tests/linux.py /path/to/betterbird /path/to/thunderbird
```

### GitHub Actions

The Mac tests use a fresh Finder folder for each paste and drag. The driver checks the destination and focuses the mail client before dragging. It performs each drag once. The source email stays open while the driver waits up to six seconds for two consecutive reads with the exact filenames and bytes. A timeout fails the check. Run `python3 tests/test_finder_transfer.py` on any platform to check how the driver handles slow, incomplete and duplicate files.

The [Linux](../.github/workflows/linux.yml), [Windows](../.github/workflows/windows.yml) and [macOS](../.github/workflows/mac.yml) workflows run on pushes to `main`, `fix/**` and `test/**`, on pull requests into `main` and on manual runs. Each job verifies the client download and checks the XPI against its source. We use [Betterbird 153.9.0esr-bb15](https://www.betterbird.eu/downloads/), Thunderbird 153.9.0 ESR and Thunderbird 164.0a1 Daily (build 20261222103014). Windows also runs each client without the add-on for comparison. macOS uses the native build for each processor.

The Windows and macOS drivers default to Betterbird. Pass `Thunderbird` as the first argument to run the compatibility checks. Use disposable desktops because these tests control the mouse and clipboard.

## Manual checks

Use a test email with a PDF and a ZIP file. On Linux and Windows, use **Ctrl+C** and **Ctrl+V**. On macOS, use **⌘C** and **⌘V**.

1. Right-click a received attachment. Check that **Copy files** appears once alongside the standard commands. Copy one attachment, then both. Right-click the collapsed attachment bar and confirm that **Copy files** copies both.
2. Copy one attachment, then both, from Inbox, Sent and an email you’re writing. Paste with the keyboard and with **Paste attachment** in the body of a separate email. Verify filenames and contents. Repeat after changing windows on Wayland. Also check keyboard paste into a folder.
3. Copy files from your PC and paste them into the body of an email. Paste ordinary text and a file path copied as text. Confirm both remain text.
4. Drag one attachment and then both attachments into a folder. Check the filenames and contents.
5. Repeat with duplicate filenames, large attachments and files moved after copying. Verify that the original email stays intact.
6. Disable the add-on. Confirm that **Copy files** and **Paste attachment** disappear and the mail client's built-in commands still work.
