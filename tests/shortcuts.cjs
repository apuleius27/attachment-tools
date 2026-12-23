const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { test } = require("node:test");
const source = (name) => fs.readFileSync(__dirname + "/../src/" + name, "utf8");

for (const [OS, os, modifier, label] of [
  ["Darwin", "mac", "metaKey", "⌘C"],
  ["WINNT", "win", "ctrlKey", "Ctrl+C"],
  ["Linux", "linux", "ctrlKey", "Ctrl+C"],
]) {
  test(os + " attachment shortcuts and menu labels", async () => {
    const menus = [];
    let onClick;
    const copies = [];
    const pastes = [];
    const scope = vm.createContext({
      Services: { appinfo: { OS } },
      Cu: { importGlobalProperties() {} },
      ChromeUtils: { importESModule: () => ({ ExtensionCommon: { ExtensionAPI: class {} } }) },
      browser: {
        filePaste: {
          start() {},
          copy: (id, all) => copies.push([id, all]),
          paste: (id) => pastes.push(id),
        },
        tabs: { query: async () => [{ id: 8, type: "mail" }] },
        runtime: { getPlatformInfo: async () => ({ os }) },
        menus: {
          create: (item) => menus.push(item),
          onClicked: {
            addListener(fn) {
              onClick = fn;
            },
          },
        },
      },
    });
    vm.runInContext(source("background.js"), scope);
    await Promise.resolve();
    assert.deepEqual(
      menus.map((m) => m.title),
      [...Array(2).fill("Copy files (" + label + ")"), "Paste attachment"],
    );

    assert.deepEqual(
      menus.flatMap((m) => [...m.contexts]),
      ["message_attachments", "compose_attachments", "all_message_attachments", "compose_body"],
    );
    assert.ok(menus.every((m) => !m.parentId));
    await onClick({ menuItemId: "copy" }, { type: "messageCompose", id: 7 });
    await onClick({ menuItemId: "copyAll" }, {});
    await onClick({ menuItemId: "paste" }, { type: "messageCompose", id: 21 });
    await onClick({ menuItemId: "paste" }, undefined);
    await onClick({ menuItemId: "unknown" }, { type: "mail", id: 4 });
    assert.deepEqual(pastes, [21]);
    assert.deepEqual(copies, [
      [7, false],
      [8, true],
    ]);
    vm.runInContext(source("api.js"), scope);
    const handler = new scope.filePaste();
    const doc = {
      nodePrincipal: { isSystemPrincipal: true },
      documentURI: "about:message",
      getElementById: () => ({ selectedItems: [{ attachment: {} }] }),
    };
    const win = { gMsgCompose: {}, GetCurrentEditorElement: () => ({ contentDocument: doc }) };
    const actions = [];
    handler.copy = async () => actions.push("copy");
    scope.clipboardPaths = () => ["example.pdf"];
    scope.paste = async () => actions.push("paste");
    function press(key, overrides = {}) {
      actions.length = 0;
      handler.key({
        isTrusted: true,
        key,
        [modifier]: true,
        currentTarget: win,
        target: { ownerDocument: doc, closest: (s) => s.includes("#attachmentList") },
        preventDefault: () => actions.push("prevent"),
        stopImmediatePropagation: () => actions.push("stop"),
        ...overrides,
      });
      return actions;
    }
    for (const key of ["c", "v"]) {
      assert.deepEqual(press(key), ["prevent", "stop", key === "c" ? "copy" : "paste"]);
      for (const overrides of [
        { [modifier]: false },
        { ctrlKey: modifier !== "ctrlKey", metaKey: modifier !== "metaKey" },
        { ctrlKey: true, metaKey: true },
        { shiftKey: true },
        { altKey: true },
        { repeat: true },
        { isTrusted: false },
      ])
        assert.deepEqual(press(key, overrides), []);
    }
    assert.deepEqual(press("c", { target: { ownerDocument: doc, closest: () => false } }), []);
    assert.deepEqual(press("v", { currentTarget: {} }), []);
    for (const ownerDocument of [
      { ...doc, nodePrincipal: { isSystemPrincipal: false } },
      { ...doc, documentURI: "about:preferences" },
    ]) {
      assert.deepEqual(
        press("c", {
          target: { ownerDocument, closest: (s) => s.includes("#attachmentList") },
        }),
        [],
      );
      assert.deepEqual(press("v", { target: { ownerDocument } }), []);
    }
    const events = new Set();
    handler.watch({ addEventListener: (type) => events.add(type) });
    assert.equal(events.has("dragstart"), os !== "mac");
    assert.equal(events.has("keydown"), true);
    scope.clipboardPaths = () => [];
    assert.deepEqual(press("v"), []);
  });
}

function runtime() {
  const scope = vm.createContext({
    URL,
    Services: { appinfo: { OS: "Linux" } },
    Cu: { importGlobalProperties() {} },
    ChromeUtils: { importESModule: () => ({ ExtensionCommon: { ExtensionAPI: class {} } }) },
  });
  vm.runInContext(source("api.js"), scope);
  return scope;
}

test("the attachment bar includes all files before or between batches", () => {
  const scope = runtime();
  const attachments = [{ name: "one.pdf" }, { name: "two.zip" }];
  const list = { children: [], selectedItems: [], itemCount: 0 };
  const doc = {
    nodePrincipal: { isSystemPrincipal: true },
    documentURI: "about:message",
    defaultView: { currentAttachments: attachments },
    getElementById: () => list,
  };
  assert.deepEqual([...scope.selection(doc, true)], attachments);
  assert.deepEqual([...scope.selection(doc)], []);
  list.children = list.selectedItems = [{ attachment: attachments[0] }];
  list.itemCount = 1;
  assert.deepEqual([...scope.selection(doc)], [attachments[0]]);
  assert.deepEqual([...scope.selection(doc, true)], attachments);
  list.children = list.selectedItems = [];
  list.itemCount = 0;
  attachments.pop();
  assert.deepEqual([...scope.selection(doc)], attachments);
  doc.nodePrincipal.isSystemPrincipal = false;
  assert.deepEqual([...scope.selection(doc, true)], []);
});

test("the menu commands require no additional permissions", () => {
  const manifest = JSON.parse(source("manifest.json"));
  assert.deepEqual(manifest.permissions, ["menus"]);
  assert.deepEqual(Object.keys(manifest.experiment_apis), ["filePaste"]);
  assert.deepEqual(
    JSON.parse(source("schema.json"))[0].functions.map((f) => f.name),
    ["start", "paste", "copy"],
  );
  for (const key of [
    "commands",
    "browser_action",
    "compose_action",
    "message_display_action",
    "options_ui",
    "content_scripts",
  ]) {
    assert.equal(key in manifest, false);
  }
});

test("a delayed GTK ownership notification does not cancel our copy, a newer copy does", () => {
  const scope = runtime();
  let token = 0;
  const data = new Map();
  scope.Ci = { nsIClipboard: { kGlobalClipboard: 1 } };
  scope.Cc = {
    "@mozilla.org/widget/transferable;1": {
      createInstance: () => ({ init() {}, setTransferData: (k, v) => data.set(k, v.data) }),
    },
    "@mozilla.org/supports-string;1": { createInstance: () => ({}) },
  };
  scope.Services.uuid = { generateUUID: () => ++token };
  scope.Services.clipboard = {
    setData() {},
    getDataSnapshotSync: () => ({ valid: false }),
  };
  scope.readFlavor = (type) => data.get(type);
  const first = scope.beginCopy();
  assert.equal(first.valid, true);
  const second = scope.beginCopy();
  assert.equal(first.valid, false);
  assert.equal(second.valid, true);
  data.clear();
  data.set("text/plain", "new text");
  assert.equal(second.valid, false);
});

test("body menu targets one compose editor and shares its pending keyboard paste", async () => {
  const scope = runtime();
  const api = new scope.filePaste();
  const editor = {};
  const win = {
    document: { nodePrincipal: { isSystemPrincipal: true } },
    GetCurrentEditorElement: () => ({ contentDocument: editor }),
    gMsgCompose: {},
  };
  const tabManager = { get: (id) => ({ nativeTab: id === 8 ? win : {} }) };
  const menu = api.getAPI({ extension: { tabManager } }).filePaste;
  const transfers = [];
  const status = [];
  api.status = (doc, text) => status.push(text);
  scope.clipboardPaths = () => ["file.pdf"];
  scope.paste = async (target, paths) => transfers.push([target, ...paths]);
  await menu.paste(7);
  win.gSendOperationInProgress = true;
  await menu.paste(8);
  win.gSendOperationInProgress = false;
  await menu.paste(8);
  assert.deepEqual(transfers, [[win, "file.pdf"]]);
  scope.clipboardPaths = () => [];
  await menu.paste(8);
  assert.equal(status.at(-1), "Copy one or more files first.");
  api.activeCopy = { snapshot: { valid: true }, targets: new Map() };
  await menu.paste(8);
  api.key({
    isTrusted: true, ctrlKey: true, key: "v", currentTarget: win,
    target: { ownerDocument: editor }, preventDefault() {}, stopImmediatePropagation() {},
  });
  assert.equal(api.activeCopy.targets.size, 1);
  assert.equal(api.activeCopy.targets.get(win).editor, editor);
  assert.equal(transfers.length, 1);
});

test("only file clipboard formats are read, never a path stored as plain text", () => {
  const scope = runtime();
  const formats = [];
  scope.readFlavor = (type) => {
    formats.push(type);
    return type === "text/plain" ? "file:///tmp/sample.pdf" : null;
  };
  assert.deepEqual([...scope.clipboardPaths()], []);
  assert.deepEqual(formats, [
    "x-special/gnome-copied-files",
    "text/uri-list",
    "application/x-moz-file",
  ]);
});

test("GTK file lists preserve spaces and Unicode and skip non-local and malformed entries", () => {
  const scope = runtime();
  const text = [
    "copy",
    "# comment",
    "file:////tmp/one%20file.pdf",
    "file:///tmp/one%20file.pdf",
    "file://localhost/tmp/caf%C3%A9.zip",
    "file://remote/tmp/file",
    "/tmp/text",
    "file:///a%00b",
    "file:///bad%",
    "https://example.invalid",
    "file:///path?query",
    "file:///tmp/a#b",
    "file:///bad%0dline",
    "file:///bad%0Aline",
  ].join("\r\n");
  const aligned = text.length % 2 ? text + "\0" : text;
  assert.deepEqual(
    [...scope.parseFileList(scope.unpack(scope.pack(aligned)))],
    ["/tmp/one file.pdf", "/tmp/café.zip"],
  );
});

test("copy selected and copy all use exactly the requested attachments", () => {
  const scope = runtime();
  const list = { children: [{ attachment: 1 }, { attachment: 2 }], itemCount: 2 };
  list.selectedItems = [list.children[1]];
  const doc = {
    nodePrincipal: { isSystemPrincipal: true },
    documentURI: "about:message",
    getElementById: () => list,
  };
  assert.deepEqual([...scope.selection(doc)], [2]);
  assert.deepEqual([...scope.selection(doc, true)], [1, 2]);
  list.selectedItems = [];
  assert.deepEqual([...scope.selection(doc)], []);
  list.itemCount = 1;
  list.getItemAtIndex = (i) => list.children[i];
  assert.deepEqual([...scope.selection(doc)], [1]);
});

test("a previous failure cannot clear a newer selection and moved files are fetched again", async () => {
  const scope = runtime();
  const api = new scope.filePaste();
  const a = { hasFile: true },
    b = { hasFile: true },
    doc = {};
  let rejectOld;
  const first = new Promise((_, reject) => {
    rejectOld = reject;
  });
  let exists = true;
  const file = { exists: () => exists, isFile: () => true, isSymlink: () => false };
  api.stage = ([item]) => (item === a ? first : Promise.resolve([file]));
  const old = api.prepare(doc, [a]);
  const current = api.prepare(doc, [b]);
  await current.ready;
  rejectOld(new Error("cancelled"));
  await assert.rejects(old.ready);
  assert.equal(api.prepare(doc, [b]), current);
  exists = false;
  assert.notEqual(api.prepare(doc, [b]), current);
  assert.equal(api.prepare(doc, [{ hasFile: true, isExternalAttachment: true }]), null);
});

test("copy and drag never reuse files already handed to another app", async () => {
  const scope = runtime();
  const api = new scope.filePaste();
  const items = [{ hasFile: true }, { hasFile: true }];
  const doc = { defaultView: { setTimeout, clearTimeout } };
  const copies = [];
  const drops = [];
  let stages = 0;
  scope.beginCopy = () => ({ valid: true });
  scope.publish = (files) => {
    copies.push(files);
    return true;
  };
  scope.Services.io = { newFileURI: (file) => ({ spec: file.path }) };
  api.status = () => {};
  api.stage = async (selection) => {
    stages++;
    return selection.map((_, i) => ({
      path: "file:///tmp/" + stages + "/" + i,
      bytes: "abc",
      exists: () => true,
      isFile: () => true,
      isSymlink: () => false,
    }));
  };
  api.dragItems = () => items;
  const drag = () => api.drag({
    currentTarget: doc.defaultView,
    originalTarget: { ownerDocument: doc },
    dataTransfer: {
      mozSetDataAt(type, file) {
        if (type === "application/x-moz-file") drops.push(file);
      },
    },
    stopImmediatePropagation() {},
  });

  await api.copy(items, doc);
  copies[0][1].bytes = "xyz";
  await api.copy(items, doc);
  assert.equal(copies[1][1].bytes, "abc");
  assert.notEqual(copies[0][1].path, copies[1][1].path);
  copies[1][0].bytes = "xyz";
  await api.prepare(doc, items).ready;
  drag();
  assert.equal(drops[0].bytes, "abc");
  drops[1].bytes = "xyz";
  await api.prepare(doc, items).ready;
  drag();
  assert.equal(drops[3].bytes, "abc");
  drops[3].bytes = "xyz";
  await api.copy(items, doc);
  assert.equal(copies[2][1].bytes, "abc");
  assert.equal(stages, 5);
});

test("quick clicks and modifier selections do not fetch attachments", () => {
  const scope = runtime();
  const api = new scope.filePaste();
  const tasks = new Map();
  const win = {
    setTimeout(fn) {
      tasks.set(1, fn);
      return 1;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
  };
  const e = { button: 0, currentTarget: win, originalTarget: { ownerDocument: {} } };
  api.dragItems = () => [{ hasFile: true }];
  let fetches = 0;
  api.prepare = () => fetches++;
  api.pressed({ ...e, ctrlKey: true });
  assert.equal(tasks.size, 0);
  api.pressed(e);
  assert.equal(tasks.size, 1);
  api.cancelDragTimer(e);
  assert.equal(tasks.size, 0);
  assert.equal(fetches, 0);
});

test("a clipboard owner offering only text is never asked for file data", () => {
  const scope = runtime();
  scope.Ci = { nsIClipboard: { kGlobalClipboard: 1 } };
  const formats = [];
  scope.Services.clipboard = {
    hasDataMatchingFlavors(types) {
      formats.push(...types);
      return types.includes("text/plain");
    },
  };
  let reads = 0;
  scope.Cc = new Proxy(
    {},
    {
      get() {
        reads++;
        throw Error("Unexpected read");
      },
    },
  );
  assert.deepEqual([...scope.clipboardPaths()], []);
  assert.equal(formats.length, 3);
  assert.equal(reads, 0);
});
