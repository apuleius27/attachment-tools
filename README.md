<img src="docs/icon.png" width="72" alt="">

# Attachment Tools for Betterbird and Thunderbird

**Copy and paste attachments between emails.** Paste files from your PC into an email, or drag attachments into a folder to save them.

[Download version 1.0.1 (XPI)](./attachment-tools-1.0.1.xpi?raw=true) · [Review permissions](#why-full-access) · [Build and test](docs/TESTING.md)

<details>
<summary>How to install from GitHub</summary>

1. Download the XPI file above.
2. Open **Add-ons and Themes** in your mail client. Click the gear icon and choose **Install Add-on From File…**.
3. Select the XPI file, review the permissions and confirm.
4. Close and reopen your mail client.

</details>

## Features by platform

| Action | Linux | Windows | macOS |
| --- | :---: | :---: | :---: |
| Copy and paste between emails | ✅ | ✅ | ✅ |
| Paste attachments into a folder on your PC | ✅ | ✅ | ✅ |
| Paste files from your PC into an email | ✅ | ✅ | ✅ |
| Drag attachments from an email to your PC | ✅ | ✅ | Built in |
| Drag files from your PC into an email | Built in | Built in | Built in |

✅ = Attachment Tools · **Built in** = no add-on required

Tested on Betterbird 153.9, Thunderbird 153.9 ESR and Thunderbird 164.0a1 Daily. We also tested Thunderbird 162 on Linux.

## How to use it

### Copy and paste

1. Select one or more files or attachments and press **Ctrl+C** (**⌘C** on macOS).
2. Click in the body of an email or open a folder on your PC, then press **Ctrl+V** (**⌘V** on macOS).

To use the mouse, right-click the selected attachments and choose **Copy files**. Right-click in the body of the email you’re writing and choose **Paste attachment**.

To copy all attachments, right-click the collapsed attachment bar and choose **Copy files**.

![The Copy files command in Betterbird’s attachment menu](docs/menu.png)

### Drag and drop

- **Save attachments** by dragging them from an email into a folder on your PC. If a download starts, repeat the drag when you see **Ready — drag again**.
- **Attach a file** by dragging it from your PC onto **Add as attachment** in the compose window. This is built into both mail clients.

## Why full access?

Attachment Tools uses an [Experiment API](https://developer.thunderbird.net/add-ons/mailextensions/experiments) to handle shortcuts, read and write file lists on the clipboard, and prepare attachments for dragging. This grants unrestricted access to your mail client and computer. Install it only if you trust the code.

The add-on stores temporary copies on your PC. On Linux and Windows, holding down the mouse button on an attachment can start a copy. Temporary files are scheduled for deletion when you quit. A crash can leave files behind, and clipboard managers may retain file paths.

Attachment Tools has no analytics or upload service.

[Review the source code](src) · [See how the add-on works](docs/TESTING.md#how-the-add-on-works)

## Issues & Questions

Post issues or questions on [GitHub Issues](https://github.com/apuleius27/attachment-tools/issues).
