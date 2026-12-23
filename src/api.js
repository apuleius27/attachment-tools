var { ExtensionCommon } = ChromeUtils.importESModule(
  "resource://gre/modules/ExtensionCommon.sys.mjs",
);

var { DownloadPaths } = ChromeUtils.importESModule(
  "resource://gre/modules/DownloadPaths.sys.mjs",
);

Cu.importGlobalProperties(["URL"]);

// Newer Gecko builds expose js-ctypes under moz-src. Load it only on native clipboard paths.
let ctypesModule;
function nativeTypes() {
  if (!ctypesModule) {
    try {
      ctypesModule = ChromeUtils.importESModule("moz-src:///toolkit/components/ctypes/ctypes.sys.mjs");
    } catch {
      ctypesModule = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
    }
  }
  return ctypesModule.ctypes;
}

/* Only explicit local file URIs are accepted, never arbitrary clipboard text. */
function parseFileList(text) {
  const entries = String(text).replace(/\0+$/g, "").split(/\r?\n/);
  const result = [];
  for (const entry of entries) {
    if (!entry || entry.startsWith("#") || entry === "copy" || entry === "cut") continue;
    if (/[\0\r\n\\]/.test(entry) || !/^file:\/\//i.test(entry)) continue;
    try {
      const uri = new URL(entry);
      if (uri.protocol !== "file:" || (uri.hostname && uri.hostname !== "localhost")) continue;
      if (uri.search || uri.hash) continue;
      const path = decodeURIComponent(uri.pathname).replace(/^\/{2,}/, "/");
      if (!path.startsWith("/") || /[\0\r\n]/.test(path)) continue;
      if (!result.includes(path)) result.push(path);
    } catch (_) {
      /* Ignore malformed clipboard entries. */
    }
  }
  return result;
}

function readFlavor(flavor) {
  try {
    // Some GTK clipboard owners return plain text for any requested type.
    // Ask only for formats the owner explicitly advertises.
    if (
      !Services.clipboard.hasDataMatchingFlavors([flavor], Ci.nsIClipboard.kGlobalClipboard)
    ) {
      return null;
    }
    const transfer = Cc["@mozilla.org/widget/transferable;1"].createInstance(
      Ci.nsITransferable,
    );
    transfer.init(null);
    transfer.addDataFlavor(flavor);
    Services.clipboard.getData(transfer, Ci.nsIClipboard.kGlobalClipboard);
    const out = {};
    transfer.getTransferData(flavor, out);
    if (flavor === "application/x-moz-file") return out.value.QueryInterface(Ci.nsIFile).path;
    try {
      return out.value.QueryInterface(Ci.nsISupportsString).data;
    } catch (_) {
      return out.value.QueryInterface(Ci.nsISupportsCString).data;
    }
  } catch (_) {
    return null;
  }
}
function fileAt(path) {
  const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  f.initWithPath(path);
  return f;
}
// GTK passes custom clipboard formats through Gecko as native UTF-16
// code units. File managers expect ASCII percent-encoded URI bytes.
function unpack(s) {
  if (!s || /^(copy|cut|file:|#)/.test(s)) return s;
  const bytes = new Uint8Array(s.length * 2);
  new Uint16Array(bytes.buffer).set(
    Array.from({ length: s.length }, (_, i) => s.charCodeAt(i)),
  );
  let raw = "";
  for (const b of bytes) raw += String.fromCharCode(b);
  return raw;
}
function pack(s) {
  if (s.length % 2) throw Error("Invalid file list length.");
  const bytes = Uint8Array.from(s, (c) => c.charCodeAt(0));
  let value = "";
  for (const unit of new Uint16Array(bytes.buffer)) value += String.fromCharCode(unit);
  return value;
}
// Windows Explorer exchanges files as CF_HDROP. Gecko's single-file
// transferable does not preserve multiple selected files in the clipboard.
function windowsFiles(files = null, snapshot = null) {
  const c = nativeTypes();
  const libs = [];
  const handle = c.voidptr_t,
    uint = c.uint32_t,
    bool = c.int32_t;
  const CF_HDROP = 15;
  function library(name) {
    const lib = c.open(name);
    libs.push(lib);
    return (fn, ...types) => lib.declare(fn, c.winapi_abi, ...types);
  }
  try {
    const user = library("user32.dll");
    const available = user("IsClipboardFormatAvailable", bool, uint);
    if (!files && !available(CF_HDROP)) return [];
    const open = user("OpenClipboard", bool, handle);
    const close = user("CloseClipboard", bool);
    // Clearing the clipboard at copy time makes our window its owner.
    // Once Explorer has focus, GetActiveWindow can return null. Reuse
    // the owner only while it belongs to this process and the copy is current.
    let owner = user("GetActiveWindow", handle)();
    if (files && owner.isNull()) {
      if (!snapshot) throw Error("Focus the email window and copy again.");
      owner = user("GetClipboardOwner", handle)();
      const pid = uint();
      const windowThread = user("GetWindowThreadProcessId", uint, handle, uint.ptr);
      if (owner.isNull() || !windowThread(owner, pid.address()) ||
          pid.value !== Services.appinfo.processID || !snapshot.valid) return false;
    }
    if (!open(owner)) throw Error("The clipboard is busy. Please try again.");
    try {
      if (!files) {
        const drop = user("GetClipboardData", handle, uint)(CF_HDROP);
        if (drop.isNull()) return [];
        const query = library("shell32.dll")(
          "DragQueryFileW",
          uint,
          handle,
          uint,
          c.char16_t.ptr,
          uint,
        );
        const count = query(drop, 0xffffffff, null, 0);
        const paths = [];
        for (let i = 0; i < count; ++i) {
          const length = query(drop, i, null, 0);
          if (!length || length > 32767) throw Error("Invalid file path.");
          const buf = c.char16_t.array(length + 1)();
          if (query(drop, i, buf, length + 1) !== length)
            throw Error("Cannot read the file list.");
          const path = buf.readString();
          if (!/^[A-Za-z]:[\\/]/.test(path)) throw Error("Only local files can be attached.");
          if (!paths.includes(path)) paths.push(path);
        }
        return paths;
      }
      const clear = user("EmptyClipboard", bool);
      if (!files.length) {
        if (!clear()) throw Error("Unable to clear the previous clipboard entry.");
        return;
      }
      const kernel = library("kernel32.dll");
      const alloc = kernel("GlobalAlloc", handle, uint, c.size_t);
      const free = kernel("GlobalFree", handle, handle);
      const lock = kernel("GlobalLock", handle, handle);
      const unlock = kernel("GlobalUnlock", bool, handle);
      const set = user("SetClipboardData", handle, uint, handle);
      // DROPFILES header (20 bytes), followed by double-NUL-terminated UTF-16 paths.
      const names = files.map((f) => f.path).join("\0") + "\0\0";
      const size = 20 + 2 * names.length;
      const block = alloc(0x42, size); // GMEM_MOVEABLE | GMEM_ZEROINIT
      if (block.isNull()) throw Error("Cannot allocate clipboard memory.");
      let transferred = false;
      try {
        const ptr = lock(block);
        if (ptr.isNull()) throw Error("Cannot access clipboard memory.");
        try {
          const words = c.cast(ptr, c.uint16_t.array(size / 2).ptr).contents;
          words[0] = 20;
          words[8] = 1; // fWide
          for (let i = 0; i < names.length; ++i) words[10 + i] = names.charCodeAt(i);
        } finally {
          unlock(block);
        }
        // Recheck with the clipboard locked so a newer copy wins.
        if (!snapshot.valid) return false;
        if (!clear() || set(CF_HDROP, block).isNull())
          throw Error("Unable to copy the files.");
        transferred = true;
        return true;
      } finally {
        if (!transferred) free(block);
      }
    } finally {
      close();
    }
  } finally {
    for (const lib of libs.reverse()) lib.close();
  }
}

// NSPasteboard represents a Finder selection as one file URL per item.
// Use fixed signatures for objc_msgSend on both Intel and Apple silicon.
function macFiles(files = null, snapshot = null) {
  const c = nativeTypes();
  const lib = c.open("/usr/lib/libobjc.A.dylib");
  try {
    const id = c.voidptr_t;
    const str = c.char.ptr;
    const abi = c.default_abi;
    const getClass = lib.declare("objc_getClass", abi, id, str);
    const selector = lib.declare("sel_registerName", abi, id, str);
    const method = (ret, ...args) => lib.declare("objc_msgSend", abi, ret, id, id, ...args);
    const get = method(id);
    const withObject = method(id, id);
    const string = method(id, str);
    const utf8 = method(str);
    const number = method(c.unsigned_long);
    const at = method(id, c.unsigned_long);
    const add = method(c.void_t, id);
    const write = method(c.int8_t, id);
    const nsString = (s) => string(getClass("NSString"), selector("stringWithUTF8String:"), s);
    const board = get(getClass("NSPasteboard"), selector("generalPasteboard"));
    if (board.isNull()) throw Error("The clipboard is unavailable.");
    if (files) {
      if (!files.length) {
        number(board, selector("clearContents"));
        return;
      }
      const urls = get(getClass("NSMutableArray"), selector("array"));
      for (const file of files) {
        const url = withObject(
          getClass("NSURL"),
          selector("fileURLWithPath:"),
          nsString(file.path),
        );
        if (url.isNull()) throw Error("Cannot copy " + file.leafName);
        add(urls, selector("addObject:"), url);
      }
      if (!snapshot.valid) return false;
      number(board, selector("clearContents"));
      if (!write(board, selector("writeObjects:"), urls))
        throw Error("Cannot copy the files to the clipboard.");
      return true;
    }
    const items = get(board, selector("pasteboardItems"));
    if (items.isNull()) return [];
    const count = Number(number(items, selector("count")).toString());
    const type = nsString("public.file-url");
    const paths = [];
    for (let i = 0; i < count; ++i) {
      const item = at(items, selector("objectAtIndex:"), i);
      const value = withObject(item, selector("stringForType:"), type);
      if (value.isNull()) continue;
      const bytes = utf8(value, selector("UTF8String"));
      if (bytes.isNull()) throw Error("Cannot read the file URL.");
      const raw = bytes.readString();
      if (/[\r\n]/.test(raw)) throw Error("Invalid file URL.");
      if (!parseFileList(raw).length) throw Error("Only local files can be attached.");
      // Finder often supplies file:///.file/id=… references. Resolve them
      // through Foundation before passing a filesystem path to Thunderbird.
      const url = withObject(getClass("NSURL"), selector("URLWithString:"), value);
      const local = get(url, selector("filePathURL"));
      const pathString = get(local, selector("path"));
      const pathBytes = utf8(pathString, selector("UTF8String"));
      if (pathBytes.isNull()) throw Error("Cannot locate the copied file.");
      const path = pathBytes.readString();
      if (!path.startsWith("/") || /[\0\r\n]/.test(path)) throw Error("Invalid file path.");
      if (!paths.includes(path)) paths.push(path);
    }
    return paths;
  } finally {
    lib.close();
  }
}

function clipboardPaths() {
  if (Services.appinfo.OS === "Darwin") return macFiles();
  if (Services.appinfo.OS === "WINNT") return windowsFiles();
  for (const type of ["x-special/gnome-copied-files", "text/uri-list"]) {
    const data = readFlavor(type);
    if (data) {
      const paths = parseFileList(unpack(data));
      if (paths.length) return paths;
    }
  }
  const native = readFlavor("application/x-moz-file");
  return native ? [native] : [];
}
// Retire the last file list synchronously, including for a paste in a folder.
// Gecko's emptyClipboard alone doesn't reliably clear another app's clipboard.
function beginCopy() {
  const clipboard = Ci.nsIClipboard.kGlobalClipboard;
  if (Services.appinfo.OS === "Darwin") macFiles([]);
  else if (Services.appinfo.OS === "WINNT") windowsFiles([]);
  else {
    // Wayland can signal an ownership change after our own write. Check the
    // per-copy marker instead of cancelling on that delayed notification.
    const flavor = "application/x-attachment-tools-pending";
    const token = Services.uuid.generateUUID().toString();
    const t = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
    t.init(null);
    const value = Cc["@mozilla.org/supports-string;1"].createInstance(Ci.nsISupportsString);
    value.data = token;
    t.setTransferData(flavor, value);
    Services.clipboard.setData(t, null, clipboard);
    return {
      get valid() {
        return readFlavor(flavor) === token;
      },
    };
  }
  // The snapshot checks the OS change counter without reading clipboard data.
  return Services.clipboard.getDataSnapshotSync(["application/x-moz-file"], clipboard);
}
function publish(files, snapshot) {
  if (Services.appinfo.OS === "Darwin") return macFiles(files, snapshot);
  if (Services.appinfo.OS === "WINNT") return windowsFiles(files, snapshot);
  const urls = files.map((f) => Services.io.newFileURI(f).spec);
  const t = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  t.init(null);
  const value = Cc["@mozilla.org/supports-string;1"].createInstance(Ci.nsISupportsString);
  // A trailing blank URI can break some file managers. Use an
  // equivalent local path with one extra slash to align the byte count.
  const data = "copy\n" + urls.join("\n");
  if (data.length % 2) urls[0] = urls[0].replace("file:///", "file:////");
  value.data = pack("copy\n" + urls.join("\n"));
  t.setTransferData("x-special/gnome-copied-files", value);
  if (files.length === 1) t.setTransferData("application/x-moz-file", files[0]);
  if (!snapshot.valid) return false;
  Services.clipboard.setData(t, null, Ci.nsIClipboard.kGlobalClipboard);
  return true;
}
async function paste(win, paths) {
  if (!paths.length) throw Error("Copy one or more files first.");
  const attachments = paths.map((path) => {
    const f = fileAt(path);
    if (!f.isFile() || !f.isReadable()) throw Error("Cannot read " + f.leafName);
    const a = Cc["@mozilla.org/messengercompose/attachment;1"].createInstance(
      Ci.nsIMsgAttachment,
    );
    a.url = Services.io.newFileURI(f).spec;
    a.name = f.leafName;
    a.size = f.fileSize;
    return a;
  });
  await win.AddAttachments(attachments);
}
// Even a trusted key press may originate inside an HTML email or web page.
function isAttachmentDocument(doc) {
  return (
    doc.nodePrincipal?.isSystemPrincipal &&
    (doc.documentURI === "about:message" || !!doc.defaultView?.gMsgCompose)
  );
}
function selection(doc, all = false) {
  if (!isAttachmentDocument(doc)) return [];
  const list = doc.getElementById("attachmentList") || doc.getElementById("attachmentBucket");
  if (!list) return [];
  // The reader can defer creating rows until expansion and render them in batches.
  const attachments = doc.documentURI === "about:message" && doc.defaultView?.currentAttachments;
  if (attachments?.length && (all || attachments.length === 1)) return [...attachments];
  let items = all ? [...list.children] : [...list.selectedItems];
  if (!items.length && list.itemCount === 1) items = [list.getItemAtIndex(0)];
  return items.map((x) => x.attachment).filter(Boolean);
}
function alertError(win, e) {
  Services.prompt.alert(win, "Attachment Tools", String(e.message || e));
}
var filePaste = class extends ExtensionCommon.ExtensionAPI {
  windows = new Set();
  pending = new WeakMap();
  dragTimers = new Map();
  staged = new Map();
  activeCopy = null;
  status(doc, text, persistent = false) {
    if (!doc.defaultView || doc.defaultView.closed) return;
    const bar = doc.getElementById("attachmentBar") || doc.getElementById("status-bar");
    if (!bar) return;
    doc.getElementById("attachment-tools-progress")?.remove();
    if (!text) return;
    const label = doc.createXULElement("label");
    label.id = "attachment-tools-progress";
    label.setAttribute("value", text);
    bar.append(label);
    if (!persistent) doc.defaultView.setTimeout(() => label.remove(), 2400);
  }
  cancelCopy() {
    const job = this.activeCopy;
    if (!job) return;
    this.activeCopy = null;
    this.status(job.source, "");
    for (const win of job.targets.keys()) {
      if (!win.closed) this.status(win.document, "Attachment paste canceled");
    }
    job.targets.clear();
  }
  async copy(items, doc) {
    if (!items.length) throw Error("Select an attachment first.");
    this.cancelCopy();
    const win = doc.defaultView;
    const job = { source: doc, snapshot: beginCopy(), targets: new Map() };
    this.activeCopy = job;
    const timer = win.setTimeout(() => {
      if (this.activeCopy === job) this.status(doc, "Copying…", true);
    }, 250);
    try {
      const entry = this.prepare(doc, items);
      // Claim the preparation before awaiting it. A later copy or drag must
      // never share paths with an app that can edit the published files.
      if (entry) this.pending.delete(doc);
      const files = entry ? await entry.ready : await this.stage(items, !!win.gMsgCompose);
      if (this.activeCopy !== job || win.closed || !job.snapshot.valid) return;
      if (!publish(files, job.snapshot)) return;
      this.activeCopy = null;
      this.status(doc, files.length === 1 ? "File copied" : files.length + " files copied");
      for (const [target, { editor, compose }] of job.targets) {
        if (target.closed || target.gMsgCompose !== compose ||
            target.GetCurrentEditorElement?.().contentDocument !== editor) continue;
        if (target.gWindowLocked || target.gSendOperationInProgress) {
          this.status(target.document, "Attachment paste canceled");
          continue;
        }
        this.status(target.document, "");
        paste(target, files.map((file) => file.path)).catch((e) => alertError(target, e));
      }
    } catch (error) {
      if (this.activeCopy === job && !win.closed) throw error;
    } finally {
      if (this.activeCopy === job) this.cancelCopy();
      win.clearTimeout(timer);
    }
  }
  async stage(items, composing = false) {
    if (!items.length) throw Error("Select an attachment first.");
    const dir = Services.dirsvc.get("TmpD", Ci.nsIFile);
    dir.append("attachment-tools-" + Services.uuid.generateUUID().toString());
    dir.create(Ci.nsIFile.DIRECTORY_TYPE, 0o700);
    const files = [];
    try {
      for (const item of items) {
        const name =
          DownloadPaths.sanitize(item.name || "attachment", {
            compressWhitespaces: false,
          }) || "attachment";
        const dest = dir.clone();
        dest.append(name);
        dest.createUnique(Ci.nsIFile.NORMAL_FILE_TYPE, 0o600);
        files.push(dest);
        if (item.fetchAttachment && item.hasFile && !item.isExternalAttachment) {
          await IOUtils.write(dest.path, new Uint8Array(await item.fetchAttachment()));
        } else if (
          composing &&
          !item.fetchAttachment &&
          !item.isExternalAttachment &&
          /^file:\/\/\//i.test(item.url)
        ) {
          const src = Services.io.newURI(item.url).QueryInterface(Ci.nsIFileURL).file;
          if (!src.isFile() || !src.isReadable()) throw Error("Cannot read " + src.leafName);
          await IOUtils.copy(src.path, dest.path);
        } else throw Error("This attachment is unavailable. Try Save As first.");
        dest.permissions = 0o600;
      }

      const cleanup = Cc["@mozilla.org/uriloader/external-helper-app-service;1"].getService(
        Ci.nsPIExternalAppLauncher,
      );
      for (const file of files) cleanup.deleteTemporaryFileOnExit(file);
      this.staged.set(dir, files);
      return files;
    } catch (e) {
      this.discard(dir, files);
      throw e;
    }
  }
  // Only remove files we created, then the directory if it is empty.
  discard(dir, files) {
    for (const file of [...files, dir]) {
      try {
        file.remove(false);
      } catch (_) {
        /* Already moved, removed or in use. */
      }
    }
  }
  dragItems(e) {
    const node = e.originalTarget;
    if (!e.isTrusted || !node.closest?.("#attachmentList .attachmentItem,#attachmentName"))
      return [];
    const doc = node.ownerDocument;
    if (!isAttachmentDocument(doc) || !doc.getElementById("attachmentList")) return [];
    const item = node.closest(".attachmentItem")?.attachment;
    const selected = selection(doc);
    return item && !selected.includes(item) ? [item] : selected;
  }
  prepare(doc, items) {
    if (!items.length || items.some((a) => a.isExternalAttachment || !a.hasFile)) return null;
    const old = this.pending.get(doc);
    if (
      old &&
      items.length === old.items.length &&
      items.every((a, i) => a === old.items[i]) &&
      (!old.files ||
        old.files.every((file) => file.exists() && file.isFile() && !file.isSymlink()))
    )
      return old;
    const entry = { items };
    this.pending.set(doc, entry);
    entry.ready = this.stage(items);
    entry.ready.then(
      (files) => (entry.files = files),
      () => {
        if (this.pending.get(doc) === entry) this.pending.delete(doc);
      },
    );
    return entry;
  }
  cancelDragTimer = (e) => {
    const win = e.currentTarget;
    if (this.dragTimers.has(win)) {
      win.clearTimeout(this.dragTimers.get(win));
      this.dragTimers.delete(win);
    }
  };
  pressed = (e) => {
    this.cancelDragTimer(e);
    if (e.button !== 0 || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return;
    const items = this.dragItems(e);
    if (!items.length) return;
    // Give quick selection clicks time to finish before fetching any data.
    const win = e.currentTarget;
    const doc = e.originalTarget.ownerDocument;
    this.dragTimers.set(
      win,
      win.setTimeout(() => {
        this.dragTimers.delete(win);
        this.prepare(doc, items);
      }, 120),
    );
  };
  drag = (e) => {
    this.cancelDragTimer(e);
    const items = this.dragItems(e);
    if (!items.length) return;
    const doc = e.originalTarget.ownerDocument;
    const entry = this.prepare(doc, items);
    if (!entry) return;
    if (!entry.files) {
      e.preventDefault();
      e.stopImmediatePropagation();
      entry.ready.then(
        () => {
          if (this.pending.get(doc) === entry) this.status(doc, "Ready — drag again");
        },
        (error) => alertError(doc.defaultView.top, error),
      );
      return;
    }
    // Keep preparations for a drag retry only until we hand out the files.
    this.pending.delete(doc);
    entry.files.forEach((f, i) => {
      const url = Services.io.newFileURI(f).spec;
      e.dataTransfer.mozSetDataAt("application/x-moz-file", f, i);
      e.dataTransfer.mozSetDataAt("application/x-moz-file-promise-url", url, i);
      e.dataTransfer.mozSetDataAt("text/x-moz-url", url + "\n" + f.leafName, i);
    });
    e.dataTransfer.effectAllowed = "copy";
    e.stopImmediatePropagation();
  };
  // Decide synchronously whether to intercept the key. Start attaching only
  // after suppressing native paste. Leave ordinary text and images alone.
  attachmentPaste(win, editor) {
    if (win.gWindowLocked || win.gSendOperationInProgress) return null;
    const job = this.activeCopy;
    if (job && !job.snapshot.valid) this.cancelCopy();
    if (this.activeCopy) {
      // One waiting paste per editor, including a shortcut followed by a click.
      return async () => {
        this.activeCopy.targets.set(win, { editor, compose: win.gMsgCompose });
        this.status(win.document, "Waiting for attachments…", true);
      };
    }
    const paths = clipboardPaths();
    return paths.length ? () => paste(win, paths) : null;
  }
  key = (event) => {
    const mac = Services.appinfo.OS === "Darwin";
    if (
      !event.isTrusted ||
      (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) ||
      event.shiftKey ||
      event.altKey ||
      event.repeat
    )
      return;
    const target = event.originalTarget || event.target;
    const doc = target.ownerDocument || target;
    const win = event.currentTarget;
    const key = event.key.toLowerCase();
    if (
      key === "c" &&
      target.closest?.("#attachmentList,#attachmentBucket,#attachmentInfo,#attachmentName") &&
      !target.closest("input,textarea")
    ) {
      const items = selection(doc);
      if (!items.length) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.copy(items, doc).catch((e) => alertError(win, e));
    }
    if (
      key === "v" &&
      win?.gMsgCompose &&
      win.GetCurrentEditorElement?.().contentDocument === doc
    ) {
      try {
        const transfer = this.attachmentPaste(win, doc);
        if (!transfer) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        transfer().catch((e) => alertError(win, e));
      } catch (error) {
        event.preventDefault();
        event.stopImmediatePropagation();
        alertError(win, error);
      }
    }
  };
  watch = (win) => {
    win.addEventListener("keydown", this.key, true);
    // Thunderbird's native file promises preserve multi-file drops in Finder.
    if (Services.appinfo.OS !== "Darwin") {
      win.addEventListener("mousedown", this.pressed, true);
      win.addEventListener("mouseup", this.cancelDragTimer, true);
      win.addEventListener("dragstart", this.drag, true);
    }
    this.windows.add(win);
  };
  observe = (win, topic) => {
    if (topic === "domwindowopened") this.watch(win);
    else {
      this.activeCopy?.targets.delete(win);
      this.dragTimers.delete(win);
      this.windows.delete(win);
    }
  };
  getAPI(context) {
    return {
      filePaste: {
        start: () => {
          for (const win of Services.wm.getEnumerator(null)) this.watch(win);
          Services.ww.registerNotification(this);
        },
        paste: async (id) => {
          // Use only the compose window whose body menu was clicked.
          const win = context.extension.tabManager.get(id).nativeTab;
          if (!win?.gMsgCompose || win.closed || !win.document.nodePrincipal.isSystemPrincipal)
            return;
          const editor = win.GetCurrentEditorElement()?.contentDocument;
          if (!editor || win.gWindowLocked || win.gSendOperationInProgress) return;
          try {
            const transfer = this.attachmentPaste(win, editor);
            if (transfer) await transfer();
            else this.status(win.document, "Copy one or more files first.");
          } catch (error) {
            alertError(win, error);
          }
        },
        copy: async (id, all) => {
          const tab = context.extension.tabManager.get(id).nativeTab;
          const win =
            tab.chromeBrowser?.contentWindow || tab.messageBrowser?.contentWindow || tab;
          try {
            const msg = win.document.getElementById("attachmentList")
              ? win
              : win.messageBrowser?.contentWindow ||
                win.document.getElementById("messageBrowser")?.contentWindow ||
                win;
            const items = selection(msg.document, all);
            return await this.copy(items, msg.document);
          } catch (e) {
            alertError(win.top, e);
          }
        },
      },
    };
  }
  onShutdown(isAppShutdown) {
    this.cancelCopy();
    Services.ww.unregisterNotification(this);
    for (const win of this.windows) {
      win.removeEventListener("keydown", this.key, true);
      win.removeEventListener("mousedown", this.pressed, true);
      win.removeEventListener("mouseup", this.cancelDragTimer, true);
      win.removeEventListener("dragstart", this.drag, true);
    }
    for (const [win, timer] of this.dragTimers) win.clearTimeout(timer);
    this.dragTimers.clear();
    this.windows.clear();
    this.pending = new WeakMap();
    // Disabling the extension must leave copied files available to open emails.
    // The mail client's exit cleanup still covers them in that case.
    if (isAppShutdown) {
      for (const [dir, files] of this.staged) this.discard(dir, files);
    }
    this.staged.clear();
  }
};
