browser.filePaste.start();
async function copy(tab, all) {
  try {
    // Betterbird may report the embedded message pane as an untyped tab.
    if (!tab?.type) {
      const tabs = await browser.tabs.query({
        active: true,
        currentWindow: true,
      });
      if (
        tabs.length !== 1 ||
        !["mail", "messageDisplay", "messageCompose"].includes(tabs[0].type)
      )
        throw Error("Open the message first.");
      tab = tabs[0];
    }
    await browser.filePaste.copy(tab.id, all);
  } catch (e) {
    // A message can close between opening its context menu and clicking Copy.
    console.error("Attachment Tools could not access the attachment tab.", e);
  }
}

// Selected items and the collapsed attachment bar have distinct contexts.
// Register the same label in each so only one top-level command appears.
browser.runtime.getPlatformInfo().then(({ os }) => {
  const title = os === "mac" ? "Copy files (⌘C)" : "Copy files (Ctrl+C)";
  browser.menus.create({
    id: "copy",
    title,
    contexts: ["message_attachments", "compose_attachments"],
  });
  browser.menus.create({
    id: "copyAll",
    title,
    contexts: ["all_message_attachments"],
  });
  browser.menus.create({
    id: "paste",
    title: "Paste attachment",
    contexts: ["compose_body"],
  });
});
browser.menus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "paste") {
    if (Number.isInteger(tab?.id)) return browser.filePaste.paste(tab.id);
    return;
  }
  if (info.menuItemId === "copy" || info.menuItemId === "copyAll")
    return copy(tab, info.menuItemId === "copyAll");
});
