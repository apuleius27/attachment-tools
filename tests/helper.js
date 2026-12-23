var { ExtensionCommon } = ChromeUtils.importESModule(
  "resource://gre/modules/ExtensionCommon.sys.mjs",
);
var { ExtensionUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/ExtensionUtils.sys.mjs",
);
var filePaste = class extends ExtensionCommon.ExtensionAPI {
  getAPI(context) {
    let release, fetching;
    return {
      filePaste: {
        act: async (id, action) => {
          const tab = context.extension.tabManager.get(id).nativeTab;
          const win =
            tab.chromeBrowser?.contentWindow || tab.messageBrowser?.contentWindow || tab;
          const msg = win.document.getElementById("attachmentList")
            ? win
            : win.messageBrowser?.contentWindow || win;
          const top = win.top;
          const wait = (ms) => new Promise((resolve) => top.setTimeout(resolve, ms));
          const until = async (test) => {
            for (let i = 0; i < 160; i++) {
              if (test()) return;
              await wait(50);
            }
            const progress = msg.document.getElementById("attachment-tools-progress");
            throw new ExtensionUtils.ExtensionError(
              "Timed out in " + action.split(":")[0] + " (focus: " + msg.document.activeElement?.id +
              ", status: " + progress?.getAttribute("value") + ")",
            );
          };
          if (action.startsWith("folder:")) {
            const [, box, message] = action.split(":");
            const { MailServices } = ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
            let step = "wait for the mail tab";
            try {
              await until(() => win.folderPane && win.threadTree && win.displayFolder);
              await until(() => MailServices.accounts.getAccount("account1")?.incomingServer);
              const root = MailServices.accounts.getAccount("account1").incomingServer.rootFolder;
              const flag = box === "Sent" ? Ci.nsMsgFolderFlags.SentMail : Ci.nsMsgFolderFlags.Inbox;
              // Some profiles create special folders at startup. Reuse an existing one.
              step = "open the local folder";
              let folder = root.getFolderWithFlags(flag) ||
                Array.from(root.subFolders).find((child) => child.name === box);
              if (!folder) {
                root.createSubfolder(box, null);
                folder = root.getChildNamed(box);
              }
              folder.setFlag(flag);
              step = "insert the sample message";
              folder.QueryInterface(Ci.nsIMsgLocalMailFolder).addMessage(
                "From - Wed Jan 01 00:00:00 2025\r\n" + win.atob(message) + "\r\n",
              );
              step = "select the local folder";
              await until(() => win.folderPane.getRowForFolder(folder.URI));
              await win.displayFolder(folder);
              await until(() => win.gFolder?.URI === folder.URI && win.gDBView?.rowCount === 1);
              step = "select the sample message";
              win.threadTree.selectedIndex = 0;
              await until(() => win.messageBrowser?.contentWindow?.currentAttachments?.length === 2 &&
                !win.messageBrowser.contentWindow.document.getElementById("attachmentView").collapsed);
            } catch (error) {
              throw new ExtensionUtils.ExtensionError(step + ": " + error + " " + error.stack);
            }
            return;
          }
          if (action === "editTemporaryCopy") {
            // Only touch the known fixture in the add-on's temporary folder.
            const bucket = win.document.getElementById("attachmentBucket");
            const url = bucket.getItemAtIndex(0).attachment.url;
            const file = Services.io.newURI(url).QueryInterface(Ci.nsIFileURL).file;
            const tmp = Services.dirsvc.get("TmpD", Ci.nsIFile);
            if (file.leafName !== "first file.txt" || !file.parent.parent.equals(tmp) ||
                !file.parent.leafName.startsWith("attachment-tools-") ||
                file.parent.isSymlink() || file.isSymlink() ||
                (await IOUtils.readUTF8(file.path)) !== "abc")
              throw new ExtensionUtils.ExtensionError("Unexpected temporary attachment");
            // Same length as the original, so checking size alone cannot pass.
            await IOUtils.writeUTF8(file.path, "xyz");
            if ((await IOUtils.readUTF8(file.path)) !== "xyz")
              throw new ExtensionUtils.ExtensionError("Could not edit the test copy");
            return;
          }
          if (action === "pasteMenu") {
            top.focus();
            const editor = win.GetCurrentEditorElement();
            editor.focus();
            await wait(300);
            const menu = win.document.getElementById("msgComposeContext");
            const x = Math.round(editor.contentWindow.mozInnerScreenX + 50);
            const y = Math.round(editor.contentWindow.mozInnerScreenY + 30);
            await IOUtils.writeUTF8(PathUtils.join(PathUtils.profileDir, "events.txt"),
              "rightclick " + x + " " + y + "\n", { mode: "appendOrCreate" });
            const commands = () => [...menu.children].filter((item) =>
              !item.hidden && item.localName === "menuitem" &&
              item.getAttribute("label") === "Paste attachment");
            await until(() => menu.state === "open" && commands().length);
            if (commands().length !== 1 || commands()[0].disabled ||
                !menu.querySelector('[command="cmd_paste"]'))
              throw new ExtensionUtils.ExtensionError("Unexpected compose menu");
            commands()[0].doCommand();
            menu.hidePopup();
            return;
          }
          if (action === "hold") {
            fetching = false;
            const gate = new Promise((resolve) => (release = resolve));
            msg.toggleAttachmentList(true, true);
            const list = msg.document.getElementById("attachmentList");
            await until(() => list?.getItemAtIndex(0)?.attachment?.hasFile);
            const item = list.getItemAtIndex(0).attachment;
            const fetch = item.fetchAttachment.bind(item);
            item.fetchAttachment = async () => {
              fetching = true;
              await gate;
              return fetch();
            };
            action = "seedClipboard";
          }
          if (action === "waitFetch") {
            await until(() => fetching);
            return;
          }
          if (action === "waitPaste") {
            await until(() => win.document.getElementById("attachment-tools-progress")
              ?.getAttribute("value") === "Waiting for attachments…");
            await wait(200);
            return;
          }
          if (action === "release") {
            release();
            return;
          }
          if (action === "seedClipboard" || action === "replaceClipboard") {
            const path = PathUtils.join(PathUtils.profileDir, "clipboard-ready");
            await IOUtils.remove(path, { ignoreAbsent: true });
            await IOUtils.writeUTF8(PathUtils.join(PathUtils.profileDir, "events.txt"),
              action + "\n", { mode: "appendOrCreate" });
            for (let i = 0; i < 160; i++) {
              if (await IOUtils.exists(path)) {
                await wait(200);
                return;
              }
              await wait(50);
            }
            throw Error("Clipboard replacement timed out");
          }
          if (action.startsWith("menu")) {
            top.focus();
            const compose = action === "menuCompose";
            const all = action === "menuAll";
            top.resizeTo(820, 680);
            top.moveTo(0, 0);
            if (!compose) msg.toggleAttachmentList(!all, true);
            else win.toggleAttachmentPane("show");
            await wait(300);
            const doc = msg.document;
            const list = doc.getElementById(compose ? "attachmentBucket" : "attachmentList");
            const item = list.getItemAtIndex(0);
            if (!all) list.selectItem(item);
            const menu = doc.getElementById(
              compose
                ? "msgComposeAttachmentItemContext"
                : all
                  ? "attachmentListContext"
                  : "attachmentItemContext",
            );
            const anchor = all ? doc.getElementById("attachmentInfo") : item;
            const rect = anchor.getBoundingClientRect();
            const coords = [
              Math.round(msg.mozInnerScreenX + rect.x + 20),
              Math.round(msg.mozInnerScreenY + rect.y + 10),
            ];
            await IOUtils.writeUTF8(
              PathUtils.join(PathUtils.profileDir, "events.txt"),
              "rightclick " + coords.join(" ") + "\n",
              { mode: "appendOrCreate" },
            );
            await until(() => [...menu.children].some((item) =>
              item.getAttribute("label")?.startsWith("Copy files (")));
            const labels = [...menu.children].filter(
              (x) => !x.hidden && x.localName === "menuitem",
            );
            dump(
              "Menu " +
                action +
                " " +
                JSON.stringify(labels.map((x) => x.getAttribute("label"))) +
                "\n",
            );
            const commands = labels.filter(
              (x) => x.getAttribute("label") ===
                (Services.appinfo.OS === "Darwin" ? "Copy files (⌘C)" : "Copy files (Ctrl+C)"),
            );
            if (commands.length !== 1)
              throw new ExtensionUtils.ExtensionError("Expected one Copy files item in " + action);
            commands[0].doCommand();
            menu.hidePopup();
            if (action === "menuSlow" || action === "menuCopy") return;
            await wait(400);
          } else if (/^(copy|drag|slowKey|pickFiles)/.test(action)) {
            top.focus();
            if (!action.startsWith("drag")) {
              top.resizeTo(820, 680);
              top.moveTo(0, 0);
              if (win.gMsgCompose) win.toggleAttachmentPane("show");
              else msg.toggleAttachmentList(true, true);
            }
            const list = msg.document.getElementById(win.gMsgCompose ? "attachmentBucket" : "attachmentList");
            await until(() => list?.itemCount === 2);
            if (Services.appinfo.OS === "Darwin") await wait(450);
            list.selectItem(list.getItemAtIndex(0));
            if (action.endsWith("2")) list.selectAll();
            list.focus();
            if (action === "slowKey" || action.startsWith("copy")) {
              const observe = (e) => {
                if (e.key.toLowerCase() !== "c") return;
                const node = e.originalTarget;
                IOUtils.writeUTF8(PathUtils.join(PathUtils.profileDir, "copy-key.txt"),
                  JSON.stringify({ target: node.id, inList: !!node.closest?.("#attachmentList"),
                    ctrl: e.ctrlKey, meta: e.metaKey, handled: e.defaultPrevented }));
                top.removeEventListener("keydown", observe, true);
              };
              top.addEventListener("keydown", observe, true);
            }
            await wait(500);
            if (Services.appinfo.OS === "Darwin" && action.startsWith("drag")) {
              const expected = Number(action.at(-1));
              await until(() => list.selectedItems.length === expected && msg.document.hasFocus());
              for (const type of ["dragstart", "dragend"]) {
                list.addEventListener(type, (event) => {
                  dump("Native " + type + " for " + expected + " file(s): " +
                    event.dataTransfer?.dropEffect + "\n");
                }, { capture: true, once: true });
              }
            }
            const rect = list.firstElementChild.getBoundingClientRect();
            action +=
              " " +
              Math.round(msg.mozInnerScreenX + rect.x + 20) +
              " " +
              Math.round(msg.mozInnerScreenY + rect.y + 10);
          } else if (/^(pc|email|slowPaste|text[12]$)/.test(action)) {
            top.focus();
            win.GetCurrentEditorElement().focus();
            await wait(300);
            if (Services.appinfo.OS === "Linux") {
              const editor = win.GetCurrentEditorElement().contentWindow;
              action +=
                " " +
                Math.round(editor.mozInnerScreenX + 50) +
                " " +
                Math.round(editor.mozInnerScreenY + 30);
            }
            if (Services.appinfo.OS === "Darwin") {
              top.resizeTo(820, 680);
              top.moveTo(0, 0);
              await wait(300);
              const editor = win.GetCurrentEditorElement().contentWindow;
              action +=
                " " +
                Math.round(editor.mozInnerScreenX + 55) +
                " " +
                Math.round(editor.mozInnerScreenY + 30);
              const observe = (e) => {
                if (e.key.toLowerCase() !== "v") return;
                dump(
                  "Shortcut in editor: " +
                    (e.originalTarget.ownerDocument === editor.document) +
                    " handled: " +
                    e.defaultPrevented +
                    "\n",
                );
                top.removeEventListener("keydown", observe, true);
              };
              top.addEventListener("keydown", observe, true);
            }
          }
          const operation = action.split(" ", 1)[0];
          await IOUtils.writeUTF8(
            PathUtils.join(PathUtils.profileDir, "events.txt"),
            action + "\n",
            { mode: "appendOrCreate" },
          );
          // Keep the source tab open until Finder has delivered the promised files.
          if (Services.appinfo.OS === "Darwin" && /^(finder|drag)[12]$/.test(operation)) {
            const checked = PathUtils.join(PathUtils.profileDir, operation + "-checked");
            for (let i = 0; i < 300; i++) {
              if (await IOUtils.exists(checked)) return;
              await wait(50);
            }
            throw new ExtensionUtils.ExtensionError("Finder did not finish " + operation);
          }
          if (action === "done" && Services.appinfo.OS === "Linux") {
            top.setTimeout(() => Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit), 200);
          }
        },
      },
    };
  }
};
